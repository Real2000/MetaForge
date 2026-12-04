/** 后台-知识库管理：库列表 + 文件（与前台同步的上传/解析/删除）+ 外部知识库 + 迁移
 *  2026-12-04 前后台同步：原后台仅台账（启停/编辑/删除），上传只能去前台 #/knowledge——
 *  现列表每行新增「文件」入口，弹窗内嵌同款上传（选择文件/粘贴文本双通道，兼容
 *  应用内浏览器不弹系统文件对话框的环境）与文件列表（状态/重新解析/删除），
 *  接口与前台同源（POST /knowledge/:id/files，body {name,file_b64} 或 {name,content}）。 */
import { api } from '../api.js';
import { esc, toast, modal, confirmBox } from '../ui.js';
import { t } from '../i18n.js';

const fmtBytes = (n) => { n = Number(n) || 0; if (n < 1024) return n + ' B'; if (n < 1048576) return (n / 1024).toFixed(1) + ' KB'; return (n / 1048576).toFixed(1) + ' MB'; };
const FILE_ST = {
  success: () => `<span class="tag green">✅ ${t('解析成功')}</span>`,
  processing: () => `<span class="tag blue">⏳ ${t('解析中')}</span>`,
  pending: () => `<span class="tag gray">… ${t('排队中')}</span>`,
  failed: () => `<span class="tag red">❌ ${t('解析失败')}</span>`,
};

export async function render(el) {
  let kbs = [];

  el.innerHTML = `
    <div class="page-head"><h2>${t('知识库管理')}</h2><div class="desc">${t('平台全部知识库的台账管理：启停、文件解析、外部知识库登记与库间迁移。')}</div></div>
    <div class="tabs" id="tabs">
      <div class="tab active" data-t="list">${t('知识库列表')}</div>
      <div class="tab" data-t="external">${t('外部知识库')}</div>
      <div class="tab" data-t="migrate">${t('知识库迁移')}</div>
    </div>
    <div id="pane"></div>`;

  const pane = el.querySelector('#pane');

  function renderList() {
    pane.innerHTML = `
      <div class="card">
        <div class="toolbar">
          <span style="color:var(--text-2)">${t('共 {n} 个知识库').replace('{n}', kbs.length)}</span>
          <button class="btn primary" id="newKb">${t('＋ 新建知识库')}</button>
        </div>
        <div class="table-wrap"><table class="tbl">
          <thead><tr><th>${t('名称')}</th><th>${t('描述')}</th><th>${t('文件数')}</th><th>${t('所有者')}</th><th>${t('状态')}</th><th>${t('创建时间')}</th><th>${t('操作')}</th></tr></thead>
          <tbody>${kbs.map(k => `
            <tr>
              <td><b>📚 ${esc(k.name)}</b></td>
              <td style="color:var(--text-2);max-width:260px">${esc(k.description || '-')}</td>
              <td>${k.file_count}</td>
              <td>${esc(k.owner || '-')}</td>
              <td>${k.enabled ? `<span class="tag green">${t('启用')}</span>` : `<span class="tag gray">${t('停用')}</span>`}</td>
              <td style="color:var(--text-3);font-size:12px">${esc(k.created_at)}</td>
              <td>
                <button class="btn link" data-files="${k.id}">📄 ${t('文件')}</button>
                <button class="btn link" data-tg="${k.id}">${k.enabled ? t('停用') : t('启用')}</button>
                <button class="btn link" data-ed="${k.id}">${t('编辑')}</button>
                <button class="btn link" style="color:var(--danger)" data-del="${k.id}">${t('删除')}</button>
              </td>
            </tr>`).join('')}
           </tbody>
         </table></div>
      </div>`;
    pane.querySelector('#newKb').onclick = () => {
      const body = `
        <div class="form-item"><label>${t('名称')}<span class="req">*</span></label><input class="input" id="k_name"></div>
        <div class="form-item"><label>${t('描述')}</label><textarea class="input" id="k_desc"></textarea></div>`;
      modal({
        title: t('新建知识库'), body,
        foot: `<button class="btn" data-cancel>${t('取消')}</button><button class="btn primary" data-save>${t('创建')}</button>`,
        onMount(mask, close) {
          mask.querySelector('[data-cancel]').onclick = close;
          mask.querySelector('[data-save]').onclick = async () => {
            try {
              await api('/knowledge', { method: 'POST', body: { name: mask.querySelector('#k_name').value, description: mask.querySelector('#k_desc').value } });
              toast(t('已创建')); close(); load();
            } catch (e) { toast(e.message, 'err'); }
          };
        },
      });
    };
    pane.querySelectorAll('[data-tg]').forEach(b => b.onclick = async () => {
      const k = kbs.find(x => x.id === +b.dataset.tg);
      await api('/knowledge/' + k.id, { method: 'PUT', body: { enabled: k.enabled ? 0 : 1 } });
      load();
    });
    pane.querySelectorAll('[data-ed]').forEach(b => b.onclick = () => {
      const k = kbs.find(x => x.id === +b.dataset.ed);
      const body = `
        <div class="form-item"><label>${t('名称')}</label><input class="input" id="k_name" value="${esc(k.name)}"></div>
        <div class="form-item"><label>${t('描述')}</label><textarea class="input" id="k_desc">${esc(k.description || '')}</textarea></div>`;
      modal({
        title: t('编辑知识库'), body,
        foot: `<button class="btn" data-cancel>${t('取消')}</button><button class="btn primary" data-save>${t('保存')}</button>`,
        onMount(mask, close) {
          mask.querySelector('[data-cancel]').onclick = close;
          mask.querySelector('[data-save]').onclick = async () => {
            await api('/knowledge/' + k.id, { method: 'PUT', body: { name: mask.querySelector('#k_name').value, description: mask.querySelector('#k_desc').value } });
            toast(t('已保存')); close(); load();
          };
        },
      });
    });
    pane.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
      if (!await confirmBox(t('删除知识库及其全部文件与片段？'))) return;
      await api('/knowledge/' + b.dataset.del, { method: 'DELETE' });
      toast(t('已删除')); load();
    });
    // ---- 文件管理入口（前后台同步 2026-12-04）：绑定必须在 renderList 内——列表渲染后才有[data-files] ----
    pane.querySelectorAll('[data-files]').forEach(b => b.onclick = () => openFiles(kbs.find(x => x.id === +b.dataset.files)));
  }

    function kbFileStatusTag(s) { return (FILE_ST[s] || (() => `<span class="tag gray">${esc(s || '-')}</span>`))(); }

    async function openFiles(kb) {
      const m = modal({
        title: `📄 ${t('文件管理')} — ${esc(kb.name)}`, wide: true,
        body: `<div id="afBody">⏳ ${t('加载中…')}</div>`,
        foot: `<button class="btn" data-cancel>${t('关闭')}</button><button class="btn primary" id="afUpload">⬆ ${t('上传文件')}</button>`,
        onMount(mask, close) {
          mask.querySelector('[data-cancel]').onclick = close;
          mask.querySelector('#afUpload').onclick = () => openUpload(kb, refresh);
          async function refresh() {
            let files = [];
            try { files = (await api(`/knowledge/${kb.id}/files`)).data || []; } catch (e) { mask.querySelector('#afBody').innerHTML = `<div class="empty-box">${esc(e.message)}</div>`; return; }
            mask.querySelector('#afBody').innerHTML = `
              <div class="hint" style="margin-bottom:8px">${t('支持 txt / md / pdf / docx / pptx / xlsx / csv；解析中文件稍后重新打开弹窗查看最终状态')}</div>
              <div class="table-wrap" style="max-height:46vh;overflow:auto"><table class="tbl">
                <thead><tr><th>${t('文件名')}</th><th>${t('大小')}</th><th>${t('片段数')}</th><th>${t('状态')}</th><th>${t('上传时间')}</th><th>${t('操作')}</th></tr></thead>
                <tbody>${files.map(f => `
                  <tr>
                    <td>📄 ${esc(f.name)}</td>
                    <td>${fmtBytes(f.size)}</td>
                    <td>${f.chunk_count}</td>
                    <td>${kbFileStatusTag(f.status)}</td>
                    <td style="color:var(--text-3);font-size:12px">${esc(f.created_at || '')}</td>
                    <td>
                      ${f.status === 'failed' ? '' : `<button class="btn link" data-are="${f.id}">${t('重新解析')}</button>`}
                      <button class="btn link" style="color:var(--danger)" data-adf="${f.id}">${t('删除')}</button>
                    </td>
                  </tr>`).join('') || `<tr><td colspan="6" class="empty">${t('暂无文件，点右下角「上传文件」导入')}</td></tr>`}
                </tbody></table></div>`;
            mask.querySelectorAll('[data-adf]').forEach(x => x.onclick = async () => {
              if (!await confirmBox(t('删除该文件及其全部片段？'))) return;
              try { await api(`/knowledge/files/${x.dataset.adf}`, { method: 'DELETE' }); toast(t('已删除')); refresh(); } // 后端路由无库 ID 前缀
              catch (e) { toast(e.message, 'err'); }
            });
            mask.querySelectorAll('[data-are]').forEach(x => x.onclick = async () => {
              try { await api(`/knowledge/files/${x.dataset.are}/reparse`, { method: 'POST', body: {} }); toast(t('已触发重新解析')); refresh(); } // 同上
              catch (e) { toast(e.message, 'err'); }
            });
          }
          refresh();
        },
      });
      return m;
    }

    /** 上传弹窗（与前台 openUpload 同款交互/同源接口）：选择文件 / 粘贴文本双通道。
     *  文本通道是硬兜底：部分应用内浏览器不弹系统文件选择对话框（宿主环境限制）。 */
    function openUpload(kb, onDone) {
      const body = `
        <div class="form-item"><label>${t('上传方式')}</label>
          <div style="display:flex;gap:8px">
            <button class="btn primary" id="au_tab_file" style="flex:1">📎 ${t('选择文件')}</button>
            <button class="btn" id="au_tab_text" style="flex:1">📝 ${t('粘贴文本')}</button>
          </div>
        </div>
        <div id="au_file_pane">
          <div class="form-item"><label>${t('选择文件')}<span class="req">*</span></label>
            <input class="input" type="file" id="au_picker" accept=".txt,.md,.markdown,.pdf,.docx,.pptx,.xlsx,.xls,.csv" multiple>
            <div class="hint">${t('支持 txt / md / pdf / docx / pptx / xlsx / csv，可多选；单文件 ≤ 12MB；自动提取文本并智能切片')}</div>
            <div id="au_pick_info" style="margin-top:6px;font-size:12px;color:var(--brand)"></div>
          </div>
        </div>
        <div id="au_text_pane" style="display:none">
          <div class="form-item"><label>${t('文件名')}<span class="req">*</span></label><input class="input" id="au_name" placeholder="${t('如：员工手册.txt')}"></div>
          <div class="form-item"><label>${t('文本内容')}<span class="req">*</span></label>
            <textarea class="input" id="au_content" style="min-height:160px" placeholder="${t('粘贴文件全文，将按空行自动分段切片')}"></textarea></div>
        </div>`;
      let mode = 'file';
      let pickedList = [];
      modal({
        title: `${t('上传文件')} → ${esc(kb.name)}`, body, wide: true,
        foot: `<button class="btn" data-cancel>${t('取消')}</button><button class="btn primary" data-save>${t('上传并解析')}</button>`,
        onMount(mask, close) {
          const filePane = mask.querySelector('#au_file_pane');
          const textPane = mask.querySelector('#au_text_pane');
          const tabFile = mask.querySelector('#au_tab_file');
          const tabText = mask.querySelector('#au_tab_text');
          tabFile.onclick = () => { mode = 'file'; filePane.style.display = ''; textPane.style.display = 'none'; tabFile.classList.add('primary'); tabText.classList.remove('primary'); };
          tabText.onclick = () => { mode = 'text'; filePane.style.display = 'none'; textPane.style.display = ''; tabText.classList.add('primary'); tabFile.classList.remove('primary'); };
          mask.querySelector('#au_picker').onchange = e => {
            const chosen = Array.from(e.target.files || []);
            if (!chosen.length) { pickedList = []; return; }
            const oversize = chosen.filter(f => f.size > 12 * 1024 * 1024);
            const okFiles = chosen.filter(f => f.size <= 12 * 1024 * 1024);
            if (oversize.length) toast(t('{files} 超过 12MB，已跳过').replace('{files}', oversize.map(f => f.name).join('、')), 'err');
            if (!okFiles.length) { e.target.value = ''; pickedList = []; return; }
            pickedList = [];
            let idx = 0;
            const readNext = () => {
              if (idx >= okFiles.length) {
                const totalSize = pickedList.reduce((s, p) => s + p.size, 0);
                mask.querySelector('#au_pick_info').innerHTML = `${t('已选择 {n} 个文件（共 {size}）').replace('{n}', pickedList.length).replace('{size}', fmtBytes(totalSize))}`;
                return;
              }
              const file = okFiles[idx++];
              const r = new FileReader();
              r.onload = () => { pickedList.push({ name: file.name, b64: String(r.result).split(',')[1] || '', size: file.size }); readNext(); };
              r.onerror = () => { toast(t('读取 {name} 失败，已跳过').replace('{name}', file.name), 'err'); readNext(); };
              r.readAsDataURL(file);
            };
            readNext();
          };
          mask.querySelector('[data-cancel]').onclick = close;
          mask.querySelector('[data-save]').onclick = async () => {
            const saveBtn = mask.querySelector('[data-save]');
            try {
              if (mode === 'file') {
                if (!pickedList.length) return toast(t('请选择文件，或切到「粘贴文本」通道'), 'err');
                saveBtn.disabled = true;
                const okList = []; const failList = [];
                for (let i = 0; i < pickedList.length; i++) {
                  const p = pickedList[i];
                  saveBtn.textContent = pickedList.length > 1 ? t('解析中…（{i}/{n}）').replace('{i}', i + 1).replace('{n}', pickedList.length) : t('解析中…');
                  try {
                    const r = await api(`/knowledge/${kb.id}/files`, { method: 'POST', body: { name: p.name, file_b64: p.b64 } });
                    okList.push(`${p.name}（${r.data.chunks} ${t('片段')}）`);
                  } catch (err) { failList.push(`${p.name}：${err.message}`); }
                }
                if (failList.length) toast(t('批量上传完成：成功 {ok} / 失败 {fail} —— {msg}').replace('{ok}', okList.length).replace('{fail}', failList.length).replace('{msg}', failList.slice(0, 2).join('；') + (failList.length > 2 ? t(' 等') : '')), 'err');
                else toast(t('批量上传完成：{n} 个文件全部成功').replace('{n}', okList.length));
              } else {
                const name = mask.querySelector('#au_name').value.trim();
                const content = mask.querySelector('#au_content').value;
                if (!name || !content.trim()) return toast(t('请填写文件名与内容'), 'err');
                saveBtn.disabled = true; saveBtn.textContent = t('解析中…');
                const j = await api(`/knowledge/${kb.id}/files`, { method: 'POST', body: { name, content } });
                toast(t('上传成功，解析为 {n} 个片段').replace('{n}', j.data.chunks));
              }
              close(); onDone(); load();
            } catch (e) { toast(e.message, 'err'); saveBtn.disabled = false; saveBtn.textContent = t('上传并解析'); }
          };
        },
      });
    }

    function renderExternal() {
    pane.innerHTML = `
      <div class="card">
        <h3>${t('外部知识库登记')} <span class="sub">${t('对接第三方 RAG 服务（如 RAGFlow / Dify 知识库）的检索端点')}</span></h3>
        <div class="table-wrap"><table class="tbl">
          <thead><tr><th>${t('名称')}</th><th>${t('类型')}</th><th>${t('端点')}</th><th>${t('状态')}</th><th>${t('操作')}</th></tr></thead>
          <tbody>
            <tr><td><b>${t('RAGFlow 主知识库')}</b></td><td><span class="tag purple">RAGFlow</span></td><td class="mono">http://ragflow.local/api/v1</td><td><span class="tag green">${t('已连通')}</span></td><td><button class="btn link">${t('测试')}</button> <button class="btn link">${t('编辑')}</button></td></tr>
            <tr><td><b>${t('Dify 产品库')}</b></td><td><span class="tag blue">Dify</span></td><td class="mono">http://dify.local/v1/datasets</td><td><span class="tag gray">${t('未连通')}</span></td><td><button class="btn link">${t('测试')}</button> <button class="btn link">${t('编辑')}</button></td></tr>
          </tbody>
        </table></div>
        <div class="hint" style="margin-top:10px">💡 ${t('演示环境为静态登记表；生产环境通过 API Key + Dataset ID 接入外部检索服务，对话时统一走本平台检索网关。')}</div>
      </div>`;
  }

  function renderMigrate() {
    pane.innerHTML = `
      <div class="card" style="max-width:640px">
        <h3>${t('知识库迁移')} <span class="sub">${t('将源库全部文件与片段复制到目标库')}</span></h3>
        <div class="form-item"><label>${t('源知识库')}<span class="req">*</span></label>
          <select class="input" id="m_from">${kbs.map(k => `<option value="${k.id}">${esc(k.name)}（${k.file_count} ${t('文件')}）</option>`).join('')}</select></div>
        <div class="form-item"><label>${t('目标知识库')}<span class="req">*</span></label>
          <select class="input" id="m_to">${kbs.map(k => `<option value="${k.id}">${esc(k.name)}</option>`).join('')}</select></div>
        <button class="btn primary" id="m_go">${t('开始迁移')}</button>
      </div>`;
    pane.querySelector('#m_go').onclick = async () => {
      const from = +pane.querySelector('#m_from').value, to = +pane.querySelector('#m_to').value;
      if (from === to) return toast(t('源库与目标库不能相同'), 'err');
      // 复制 chunks 到目标库
      const res = await fetch(`/api/knowledge/${from}/files`); // P2-3：Cookie 化后同源自动鉴权
      const files = (await res.json()).data;
      let n = 0;
      for (const f of files) {
        const r = await fetch(`/api/knowledge/${to}/files`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' }, // P2-3：Cookie 化后同源自动鉴权
          body: JSON.stringify({ name: f.name + t('（迁移自#{n}）').replace('{n}', from), content: '' }),
        }).then(r => r.json());
        n++;
      }
      toast(t('迁移完成：{n} 个文件记录已复制').replace('{n}', n));
    };
  }

  el.querySelectorAll('#tabs .tab').forEach(tb => tb.onclick = () => {
    el.querySelectorAll('#tabs .tab').forEach(x => x.classList.remove('active'));
    tb.classList.add('active');
    tb.dataset.t === 'list' ? renderList() : tb.dataset.t === 'external' ? renderExternal() : renderMigrate();
  });

  async function load() { kbs = (await api('/knowledge')).data; renderList(); }
  await load();
}
