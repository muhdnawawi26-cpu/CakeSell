/* CakeSell – platform owner's screens for home page banners and vouchers. app.js passes in the helpers it needs.
   The server checks every request; nothing here is what keeps other people out. */
window.CakeAdmin = helpers => {
  'use strict';
  const { api, esc, modal, closeModal, toast, refresh, rerender, readImage } = helpers;

  const VOUCHER_TYPES = { percent: 'Percentage off', fixed: 'Amount off (RM)', ship: 'Free shipping' };
  const SAVE_BUTTONS = '<div class="row" style="justify-content:flex-end"><button type="button" class="btn" data-act="closeModal">Cancel</button><button class="btn primary">Save</button></div>';

  let data = null, loading = false, loadError = '';
  let newPicture;   // newly chosen banner picture; undefined = keep what the banner has

  const find = selector => document.querySelector(selector);
  // the server counts expiry dates in Malaysia time
  const today = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);

  async function load() {
    if (loading) return;
    loading = true;
    loadError = '';
    try {
      data = await api('admin/data');
    } catch (error) {
      loadError = error.message;
    }
    loading = false;
    if (location.hash.startsWith('#/admin')) rerender();
  }

  /* ---------- lists ---------- */
  const onOffButton = (action, id, on) => `<button class="btn sm ${on ? 'primary' : 'outline'}" data-act="${action}" data-id="${esc(id)}" aria-pressed="${on}">${on ? 'On' : 'Off'}</button>`;
  const rowButtons = (kind, id) => `<button class="btn sm" data-act="adm-${kind}-edit" data-id="${esc(id)}">Edit</button> <button class="linkbtn" style="color:#d33" data-act="adm-${kind}-del" data-id="${esc(id)}">Delete</button>`;

  const section = (title, kind, headings, rows, emptyText) => `<div class="card"><div class="row wrap" style="justify-content:space-between;margin-bottom:10px"><div class="section-title" style="margin:0">${title}</div><button class="btn primary" data-act="adm-${kind}-edit" data-id="">+ Add ${kind === 'ban' ? 'banner' : 'voucher'}</button></div>
    ${rows.length ? `<div class="overflow"><table class="dtable"><tr>${headings.map(h => `<th>${h}</th>`).join('')}</tr>${rows.join('')}</table></div>` : `<p class="muted">${emptyText}</p>`}</div>`;

  function bannerRow(banner, index) {
    const isFirst = index === 0;
    const isLast = index === data.banners.length - 1;
    return `<tr><td><img src="${esc(banner.img)}" alt="" style="width:80px;height:70px;object-fit:cover;border-radius:6px"></td>
      <td><b>${esc(banner.title)}</b><div class="small muted" style="word-break:break-all">${esc(banner.link)}</div></td>
      <td>${onOffButton('adm-ban-toggle', banner.id, banner.active)}</td>
      <td style="white-space:nowrap"><button class="btn sm" data-act="adm-ban-move" data-dir="up" data-id="${banner.id}" aria-label="Move up" ${isFirst ? 'disabled' : ''}>↑</button> <button class="btn sm" data-act="adm-ban-move" data-dir="down" data-id="${banner.id}" aria-label="Move down" ${isLast ? 'disabled' : ''}>↓</button></td>
      <td style="white-space:nowrap">${rowButtons('ban', banner.id)}</td></tr>`;
  }

  function voucherRow(v) {
    const expired = v.expires < today() ? ' <span style="color:#d33">Expired</span>' : '';
    return `<tr><td><b>${esc(v.code)}</b></td><td>${esc(v.desc)}</td>
      <td>${v.expires ? `${esc(v.expires)}${expired}` : '<span class="muted">Never</span>'}</td>
      <td>${onOffButton('adm-vou-toggle', v.code, v.active)}</td>
      <td style="white-space:nowrap">${rowButtons('vou', v.code)}</td></tr>`;
  }

  const bannerSection = () => section(`Banners (${data.banners.length} of 10)`, 'ban', ['Picture', 'Title', 'Shown', 'Order', ''],
    data.banners.map(bannerRow), 'No banners yet. The home page shows product photos until you add one.');

  const voucherSection = () => section(`Vouchers (${data.vouchers.length})`, 'vou', ['Code', 'Rule', 'Expires', 'Active', ''],
    data.vouchers.map(voucherRow), 'No vouchers yet.');

  function view(query) {
    const tab = query.tab === 'vouchers' ? 'vouchers' : 'banners';
    const links = [['banners', 'Banners'], ['vouchers', 'Vouchers']]
      .map(([key, label]) => `<a class="${tab === key ? 'on' : ''}" href="#/admin?tab=${key}">${label}</a>`).join('');
    const header = `<h2 style="margin-top:0;font-family:var(--serif)">Admin</h2><div class="tabs">${links}</div>`;

    if (data) return header + (tab === 'banners' ? bannerSection() : voucherSection());
    if (loadError) return `${header}<div class="card"><p>${esc(loadError)}</p><button class="btn" data-act="adm-retry">Try again</button></div>`;
    load();
    return `${header}<div class="card"><p class="muted">Loading…</p></div>`;
  }

  /* ---------- forms ---------- */
  const preview = src => src ? `<img src="${esc(src)}" alt="" style="height:90px;border-radius:6px">` : '';
  const activeBox = on => `<div><label><input type="checkbox" name="active" ${on ? 'checked' : ''} style="width:auto"> On</label></div>`;

  function bannerForm(id) {
    const banner = data.banners.find(b => b.id === id) || { title: '', link: '', active: true, img: '' };
    newPicture = undefined;
    modal(`<h3>${id ? 'Edit' : 'Add'} banner</h3><form data-form="adm-banner" data-id="${esc(id)}" class="form">
      <div><label>Title (describes the picture)</label><input name="title" required maxlength="80" value="${esc(banner.title)}"></div>
      <div><label>Picture ${id ? '(choose a new file to replace)' : ''}</label><input type="file" accept="image/*" id="adm-file" ${id ? '' : 'required'}>
        <div class="small muted">Nearly square, about 880 × 780. Edges may be cropped.</div><div id="adm-prev" style="margin-top:8px">${preview(banner.img)}</div></div>
      <div><label>Link (optional)</label><input name="link" maxlength="300" placeholder="#/search or https://…" value="${esc(banner.link)}"></div>
      ${activeBox(banner.active)}${SAVE_BUTTONS}</form>`);

    find('#adm-file').onchange = event => {
      const input = event.target;
      const previewBox = find('#adm-prev');
      if (!input.files[0]) return;
      const showPicture = dataUrl => {
        newPicture = dataUrl;
        previewBox.innerHTML = preview(dataUrl);
      };
      const rejectPicture = () => {
        newPicture = undefined;
        input.value = '';
        previewBox.innerHTML = preview(banner.img);
        toast('That file is not a picture we can read');
      };
      readImage(input.files[0], showPicture, 1200, rejectPicture);
    };
  }

  // the value only applies to percent and fixed, the cap only to percent
  function showTypeFields(type) {
    const valueRow = find('#adm-value-row');
    valueRow.hidden = type === 'ship';
    valueRow.querySelector('input').required = type !== 'ship';
    valueRow.querySelector('label').textContent = type === 'percent' ? 'Percentage (1 to 100)' : 'Amount (RM)';
    find('#adm-max-row').hidden = type !== 'percent';
  }

  document.addEventListener('change', event => {
    if (event.target.dataset.chg === 'adm-type') showTypeFields(event.target.value);
  });

  function voucherForm(code) {
    const v = data.vouchers.find(x => x.code === code) || { code: '', type: 'percent', value: '', min: 0, max: 0, expires: '', active: true };
    const typeOptions = Object.entries(VOUCHER_TYPES)
      .map(([key, label]) => `<option value="${key}" ${v.type === key ? 'selected' : ''}>${label}</option>`).join('');
    modal(`<h3>${code ? 'Edit' : 'Add'} voucher</h3><form data-form="adm-voucher" data-id="${esc(code)}" class="form">
      <div><label>Code (3 to 20 letters or digits)</label><input name="code" required pattern="[A-Za-z0-9]{3,20}" maxlength="20" value="${esc(v.code)}" ${code ? 'readonly' : ''} style="text-transform:uppercase"></div>
      <div><label>Type</label><select name="type" data-chg="adm-type">${typeOptions}</select></div>
      <div id="adm-value-row"><label></label><input name="value" type="number" min="0.01" step="0.01" value="${v.value || ''}"></div>
      <div><label>Minimum spend (RM, optional)</label><input name="min" type="number" min="0" step="0.01" value="${v.min || ''}"></div>
      <div id="adm-max-row"><label>Maximum discount (RM, optional)</label><input name="max" type="number" min="0" step="0.01" value="${v.max || ''}"></div>
      <div><label>Expiry date (optional, still works on that day)</label><input name="expires" type="date" value="${esc(v.expires)}"></div>
      ${activeBox(v.active)}${SAVE_BUTTONS}</form>`);
    showTypeFields(v.type);
  }

  /* ---------- actions ---------- */
  // after any change, reload this page's data and the storefront's, so they match
  async function reloadAfterChange(message) {
    data = await api('admin/data');
    await refresh();
    closeModal();
    if (message) toast(message);
    rerender();
  }

  async function click(action, button) {
    const { id, dir } = button.dataset;
    switch (action) {
      case 'adm-retry':
        loadError = '';
        rerender();
        return;
      case 'adm-ban-edit':
        bannerForm(id);
        return;
      case 'adm-vou-edit':
        voucherForm(id);
        return;
      case 'adm-ban-move':
        await api(`admin/banners/${id}/move`, 'POST', { dir });
        await reloadAfterChange();
        return;
      case 'adm-ban-toggle': {
        const banner = data.banners.find(b => b.id === id);
        await api('admin/banners', 'POST', { id, title: banner.title, link: banner.link, active: !banner.active });
        await reloadAfterChange();
        return;
      }
      case 'adm-vou-toggle': {
        const voucher = data.vouchers.find(v => v.code === id);
        await api('admin/vouchers', 'POST', { ...voucher, isNew: false, active: !voucher.active });
        await reloadAfterChange();
        return;
      }
      case 'adm-ban-del':
        if (!confirm('Delete this banner?')) return;
        await api('admin/banners/' + id, 'DELETE');
        await reloadAfterChange('Banner deleted');
        return;
      case 'adm-vou-del':
        if (!confirm(`Delete voucher ${id}?`)) return;
        await api('admin/vouchers/' + id, 'DELETE');
        await reloadAfterChange('Voucher deleted');
    }
  }

  async function submit(name, form) {
    const fields = Object.fromEntries(new FormData(form));
    const { id } = form.dataset;
    const active = 'active' in fields;   // an unticked checkbox is left out of FormData

    if (name === 'adm-banner') {
      if (!id && !newPicture) {
        toast('Please choose a picture');
        return;
      }
      await api('admin/banners', 'POST', { id: id || undefined, title: fields.title, link: fields.link, active, img: newPicture });
      await reloadAfterChange('Banner saved');
      return;
    }
    if (name === 'adm-voucher') {
      const { code, type, value, min, max, expires } = fields;
      await api('admin/vouchers', 'POST', { isNew: !id, code, type, value, min, max, expires, active });
      await reloadAfterChange('Voucher saved');
    }
  }

  // reset makes the next visit fetch fresh data
  function reset() {
    data = null;
    loadError = '';
  }

  return { view, click, submit, reset };
};
