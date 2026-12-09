/** 后台-事件中心（P1 2026-12-09 对标 KYMO 补齐）
 *  事件定义 CRUD + 出站 Webhook 投递记录 + 手动触发测试
 */
import { api } from '../api.js';
import { esc, toast, modal, confirmBox } from '../ui.js';
import { t } from '../i18n.js';

export async function render(el) {
  let events = [];

  el.innerHTML = `
  <div class="page-head"><h2>${t('事件中心')}</h2><div class="desc">${t('事件定义 + 出站 Webhook 投递——审计操作匹配后自动推送，支持手动触发测试验证可达性')}</div></div>
  <div class="card" style="margin-bottom:14px;padding:14px 18px">
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
      <h3 style="margin:0">📡 ${t('事件列表')}</h3>
      <button class="btn sm primary" id="newEvent" style="margin-left:auto">＋ ${t('新增事件')}</button>
    </div>
    <div class="table-wrap" style="margin-top:10px"><table class="tbl">
      <thead><tr><th>${t('名称')}</th><th>${t('类型')}</th><th>${t('匹配规则')}</th><th>${t('Webhook')}</th><th>${t('状态')}</th><th>${t('投递数')}</th><th>${t('操作')}</th></tr></thead>
      <tbody id="evBody"></tbody>
    </table></div>
  </div>
  <div class="card" style="padding:14px 18px">
    <h3 style="margin:0 0 10px">📤 ${t('投递记录')}</h3>
    <div class="table-wrap"><table class="tbl">
      <thead><tr><th>${t('时间')}</th><th>${t('事件')}</th><th>${t('状态')}</th><th>${t('响应码')}</th><th>${t('响应')}</th></tr></thead>
      <tbody id="delBody"></tbody>
    </table></div>
  </div>`;

  async function load() {
    try { events = (await api('/events')).data; } catch { return; }
    el.querySelector('#evBody').innerHTML = events.map(e => `
      <tr>
        <td><b>${esc(e.name)}</b></td>
        <td><span class="tag blue">${esc(e.event_type)}</span></td>
        <td style="font-size:12px;color:var(--text-3)">${esc(e.trigger_source)} · ${esc(e.match_action || '-')}${e.match_detail_keyword ? ' / ' + esc(e.match_detail_keyword) : ''}</td>
        <td style="font-size:12px;max-width:200px;word-break:break-all">${esc(e.webhook_url)}</td>
        <td>${e.enabled ? `<span class="tag green">${t('启用')}</span>` : `<span class="tag gray">${t('停用')}</span>`}</td>
        <td>${e.delivery_count || 0}</td>
        <td>
          <button class="btn sm" data-test="${e.id}">${t('测试')}</button>
          <button class="btn sm" data-edit="${e.id}">${t('编辑')}</button>
          <button class="btn sm" style="color:#dc2626" data-del="${e.id}">${t('删除')}</button>
        </td>
      </tr>`).join('') || `<tr><td colspan="7" class="empty">${t('暂无事件定义')}</td></tr>`;
    // 投递记录取第一个事件的
    if (events.length) loadDeliveries(events[0].id);
  }

  async function loadDeliveries(eid) {
    let rows;
    try { rows = (await api(`/events/${eid}/deliveries`)).data; } catch { return; }
    el.querySelector('#delBody').innerHTML = rows.map(d => `
      <tr>
        <td style="color:var(--text-3);font-size:12px">${esc((d.created_at || '').slice(0, 16))}</td>
        <td>${esc(d.event_name)}</td>
        <td>${d.status === 'success' ? `<span class="tag green">${t('成功')}</span>` : `<span class="tag red">${t('失败')}</span>`}</td>
        <td>${d.response_code || '-'}</td>
        <td style="font-size:12px;max-width:300px;word-break:break-all">${esc((d.response_body || d.payload || '').slice(0, 120))}</td>
      </tr>`).join('') || `<tr><td colspan="5" class="empty">${t('暂无投递记录')}</td></tr>`;
  }

  function openCreate(editRow) {
    const e = editRow || { event_type: 'custom', trigger_source: 'audit', match_action: '', match_detail_keyword: '', webhook_url: '', enabled: 1 };
    modal({
      title: editRow ? `${t('编辑事件')}` : `＋ ${t('新增事件')}`,
      body: `
        <div style="display:flex;flex-direction:column;gap:10px">
          <div><label>${t('事件名称')}</label><input class="input" id="fName" value="${esc(e.name || '')}" placeholder="${t('如：用户删除告警')}"></div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <div><label>${t('事件类型')}</label><select class="input" id="fType">
            <option value="custom" ${e.event_type === 'custom' ? 'selected' : ''}>${t('自定义')}</option>
            <option value="audit" ${e.event_type === 'audit' ? 'selected' : ''}>${t('审计')}</option>
            <option value="security" ${e.event_type === 'security' ? 'selected' : ''}>${t('安全')}</option>
            <option value="quota" ${e.event_type === 'quota' ? 'selected' : ''}>${t('配额')}</option>
          </select></div>
          <div><label>${t('触发源')}</label><select class="input" id="fSource">
            <option value="audit" ${e.trigger_source === 'audit' ? 'selected' : ''}>${t('审计操作')}</option>
            <option value="security" ${e.trigger_source === 'security' ? 'selected' : ''}>${t('安全事件')}</option>
            <option value="quota" ${e.trigger_source === 'quota' ? 'selected' : ''}>${t('配额')}</option>
          </select></div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <div><label>${t('匹配操作（审计 action 名）')}</label><input class="input" id="fAction" value="${esc(e.match_action || '')}" placeholder="${t('如：删除用户')}"></div>
          <div><label>${t('详情关键词')}</label><input class="input" id="fKeyword" value="${esc(e.match_detail_keyword || '')}" placeholder="${t('可选，模糊匹配')}"></div>
        </div>
        <div><label>${t('Webhook URL')}</label><input class="input" id="fUrl" value="${esc(e.webhook_url || '')}" placeholder="https://your-webhook.example.com/endpoint"></div>
        <div><label><input type="checkbox" id="fEnabled" ${e.enabled ? 'checked' : ''}> ${t('启用')}</label></div>
        </div>`,
      foot: `<button class="btn" data-cancel>${t('取消')}</button><button class="btn primary" data-save>${t('保存')}</button>`,
      onMask(mask, close) {
        mask.querySelector('[data-cancel]').onclick = close;
        mask.querySelector('[data-save]').onclick = async () => {
          const body = {
            name: mask.querySelector('#fName').value.trim(),
            event_type: mask.querySelector('#fType').value,
            trigger_source: mask.querySelector('#fSource').value,
            match_action: mask.querySelector('#fAction').value.trim(),
            match_detail_keyword: mask.querySelector('#fKeyword').value.trim(),
            webhook_url: mask.querySelector('#fUrl').value.trim(),
            enabled: mask.querySelector('#fEnabled').checked,
          };
          if (!body.name) return toast(t('事件名称必填'), 'err');
          if (!body.webhook_url) return toast(t('Webhook URL 必填'), 'err');
          try {
            if (editRow) await api(`/events/${editRow.id}`, { method: 'PUT', body });
            else await api('/events', { method: 'POST', body });
            close(); toast(t('已保存')); load();
          } catch (e) { toast(e.message, 'err'); }
        };
      },
    });
  }

  el.querySelector('#newEvent').onclick = () => openCreate();
  el.querySelector('#evBody').addEventListener('click', async e => {
    const btn = e.target.closest('[data-test],[data-edit],[data-del]');
    if (!btn) return;
    if (btn.dataset.test) {
      try { const j = await api(`/events/${btn.dataset.test}/test`, { method: 'POST' }); toast(j.msg); loadDeliveries(+btn.dataset.test); }
      catch (e) { toast(e.message, 'err'); }
    }
    if (btn.dataset.edit) { const ev = events.find(x => x.id === +btn.dataset.edit); if (ev) openCreate(ev); }
    if (btn.dataset.del) {
      const ev = events.find(x => x.id === +btn.dataset.del);
      if (!(await confirmBox(t('确定删除事件「{name}」？投递记录将一并清理。').replace('{name}', ev.name)))) return;
      try { await api(`/events/${btn.dataset.del}`, { method: 'DELETE' }); toast(t('已删除')); load(); }
      catch (e) { toast(e.message, 'err'); }
    }
  });

  await load();
}
