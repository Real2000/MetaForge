/** 后台-审核中心（P0 2026-12-10 对标 KYMO 补齐）
 *  审核工单队列：展示待审核智能体 + 批准/驳回操作（API 现成：GET /agents/review-queue + POST /agents/:id/review）
 */
import { api } from '../api.js';
import { esc, toast, modal, confirmBox } from '../ui.js';
import { t } from '../i18n.js';

export async function render(el) {
  let queue = [];

  el.innerHTML = `
  <div class="page-head"><h2>${t('审核中心')}</h2><div class="desc">${t('企业版智能体发布审核——提审人提交后在此审批，批准后自动发布到广场，驳回通知提审人整改')}</div></div>
  <div class="card" style="padding:14px 18px;margin-bottom:14px;display:flex;align-items:center;gap:10px">
    <h3 style="margin:0">📋 ${t('待审核队列')}</h3>
    <span style="flex:1"></span>
    <button class="btn sm" id="refreshBtn">🔄 ${t('刷新')}</button>
  </div>
  <div id="queueArea"></div>`;

  async function load() {
    try { queue = (await api('/agents/review-queue')).data; } catch { return; }
    const area = el.querySelector('#queueArea');
    if (!queue.length) {
      area.innerHTML = `<div class="card" style="padding:28px;text-align:center;color:var(--text-3)">
        <div style="font-size:34px;margin-bottom:8px">✅</div>
        ${t('暂无待审核智能体——企业版非管理员发布需审核，社区/专业版与管理员直接发布')}
      </div>`;
      return;
    }
    area.innerHTML = queue.map(a => `
      <div class="card" style="padding:16px 18px;margin-bottom:12px">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px">
          <b style="font-size:15px">${esc(a.name)}</b>
          <span class="tag blue">${esc(a.type || 'agent')}</span>
          ${a.category ? `<span class="tag gray">${esc(a.category)}</span>` : ''}
          <span style="flex:1"></span>
          <span style="font-size:12px;color:var(--text-3)">提审人：${esc(a.submit_by || '-')} · ${esc((a.submitted_at || '').slice(0, 16))}</span>
        </div>
        ${a.description ? `<div style="font-size:13px;color:var(--text-2);margin-bottom:6px;line-height:1.6">${esc(a.description)}</div>` : ''}
        ${a.submit_comment ? `<div style="font-size:12px;color:var(--text-3);margin-bottom:10px;padding:8px 12px;background:#f0f7ff;border-radius:8px">📝 ${t('提审说明')}：${esc(a.submit_comment)}</div>` : ''}
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn sm primary" data-approve="${a.id}">✅ ${t('批准发布')}</button>
          <button class="btn sm danger" data-reject="${a.id}">❌ ${t('驳回')}</button>
        </div>
      </div>`).join('');
  }

  el.querySelector('#refreshBtn').onclick = load;
  el.querySelector('#queueArea').addEventListener('click', async e => {
    const btn = e.target.closest('[data-approve],[data-reject]');
    if (!btn) return;
    const id = btn.dataset.approve || btn.dataset.reject;
    const agent = queue.find(x => x.id === +id);
    if (!agent) return;
    if (btn.dataset.approve) {
      try {
        const j = await api(`/agents/${id}/review`, { method: 'POST', body: { action: 'approve', comment: '' } });
        toast(j.msg); load();
      } catch (e) { toast(e.message, 'err'); }
    }
    if (btn.dataset.reject) {
      modal({
        title: `❌ ${t('驳回')} - ${esc(agent.name)}`,
        body: `<div class="form-item"><label>${t('审核意见（必填，提审人需知道整改方向）')}</label>
          <textarea class="input" id="rejectComment" rows="3" style="resize:vertical" placeholder="${t('请说明驳回原因与整改建议')}"></textarea></div>`,
        foot: `<button class="btn" data-cancel>${t('取消')}</button><button class="btn danger" data-save>${t('确认驳回')}</button>`,
        onMask(mask, close) {
          mask.querySelector('[data-cancel]').onclick = close;
          mask.querySelector('[data-save]').onclick = async () => {
            const comment = mask.querySelector('#rejectComment').value.trim();
            if (!comment) return toast(t('审核意见必填'), 'err');
            try {
              const j = await api(`/agents/${id}/review`, { method: 'POST', body: { action: 'reject', comment } });
              toast(j.msg); close(); load();
            } catch (e) { toast(e.message, 'err'); }
          };
        },
      });
    }
  });

  await load();
}
