// ==UserScript==
// @name         抖音收藏表情导出
// @namespace    https://www.douyin.com/
// @version      1.0.0
// @author       phdsx
// @description  预览并勾选私信收藏表情，按抖音提供的文件字节保存，支持批量 ZIP。
// @match        https://www.douyin.com/*
// @match        https://douyin.com/*
// @run-at       document-idle
// @noframes
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @connect      byteimg.com
// @connect      douyinpic.com
// @connect      douyincdn.com
// @connect      douyinstatic.com
// @connect      douyin.com
// @connect      pstatp.com
// ==/UserScript==

(() => {
  'use strict';

  const panelSelector = '.componentsemojiemojiPanel';
  const tabSelector = '.emojiEmojisModalTabsubTab';
  const gridSelector = '.componentsemojitabPanel';
  const cardSelector = '.emojiEmojiItememojiItem';
  const cdnDomains = ['byteimg.com', 'douyinpic.com', 'douyincdn.com', 'douyinstatic.com', 'douyin.com', 'pstatp.com'];
  const originalAttributes = ['data-original-url', 'data-original-src', 'data-origin-src', 'data-full-src', 'data-original'];
  const entries = new Map();
  const selected = new Set();
  let picker = null;
  let scanTimer = 0;
  let collecting = false;
  let stopCollecting = false;
  let exporting = false;
  let downloadUrl = '';

  function favoriteGrid() {
    if (!picker?.isConnected || !picker.getClientRects().length ||
        getComputedStyle(picker).visibility === 'hidden') return null;

    const active = picker.querySelector(
      `${tabSelector}[class*="emojiEmojisModalTabactive"], [role="tab"][aria-selected="true"]`
    );
    if (!active) return null;
    const hasFavoriteLabel = [active.getAttribute('aria-label'), active.getAttribute('title'), active.textContent]
      .some(label => /^(?:我的)?收藏(?:的)?(?:表情(?:包)?)?$|^favou?rites?$/i.test(label?.trim() || ''));
    const heart = active.matches(tabSelector) &&
      Array.from(active.querySelectorAll('svg path')).some(path =>
        /^m12\.52\s+5\.65(?:\b|\.)/i.test(path.getAttribute('d') || ''));
    if (!heart && !hasFavoriteLabel) return null;
    return picker.querySelector(gridSelector);
  }

  function mediaUrl(value) {
    if (!value) return null;
    try {
      const url = new URL(value, location.href);
      if (url.protocol === 'blob:' && url.origin === location.origin) return url;
      if (url.protocol === 'data:' && /^data:image\//i.test(url.href)) return url;
      if (url.protocol === 'https:' && !url.username && !url.password &&
          cdnDomains.some(domain => url.hostname === domain || url.hostname.endsWith('.' + domain))) return url;
    } catch {
      // Unusable attributes can be present while a card is loading.
    }
    return null;
  }

  function identity(url) {
    if (url.protocol !== 'https:') return url.href;
    const [path, template] = url.pathname.split('~', 2);
    if (template?.startsWith('tplv-') && /(?:^|\.)byteimg\.com$/.test(url.hostname)) return 'imagex:' + path;
    if (/^p\d+-im-emoticon(?:-sign)?\.byteimg\.com$/.test(url.hostname)) {
      return 'emoticon:' + path;
    }
    return url.href.split('#')[0];
  }

  function readCard(card) {
    const image = card.querySelector('img');
    const surface = image || card.querySelector('.commonMyImageimgReal') || card.querySelector('.emojiEmojiItemimgBox');
    if (!surface) return null;
    const box = surface.closest('.emojiEmojiItemimgBox');
    const picture = image?.closest('picture');
    let original = null;
    for (const node of [surface, picture, box, card]) {
      if (!node) continue;
      original = originalAttributes.map(attribute => mediaUrl(node.getAttribute(attribute))).find(Boolean);
      if (original) break;
    }

    let preview = [image?.currentSrc, image?.getAttribute('src'), surface.getAttribute('data-src')]
      .map(mediaUrl).find(url => url && !(url.protocol === 'data:' && image?.naturalWidth <= 1));
    if (!preview) {
      const background = /^url\(["']?(.*?)["']?\)$/.exec(getComputedStyle(surface).backgroundImage)?.[1];
      preview = mediaUrl(background);
    }
    let largest = null;
    let largestSize = 0;
    for (const list of [image?.getAttribute('srcset'), ...Array.from(picture?.querySelectorAll('source') || [],
      source => source.getAttribute('srcset'))]) {
      if (!list || /data:/i.test(list)) continue;
      for (const candidate of list.split(',')) {
        const match = /^(\S+)\s+([\d.]+)(w|x)$/.exec(candidate.trim());
        if (!match) continue;
        const url = mediaUrl(match[1]);
        const size = Number(match[2]) * (match[3] === 'x' ? (image?.clientWidth || 1) : 1);
        if (url && size > largestSize) {
          largest = url;
          largestSize = size;
        }
      }
    }
    preview ||= largest || original;
    if (!preview) return null;

    const larger = largest && largest.href !== preview.href && largestSize > (image?.naturalWidth || 0);
    const source = original || (larger && largest) || preview;
    const quality = original ? 3 : larger ? 2 : 1;
    const declaredSize = /resize:(\d+):(\d+)/i.exec(source.pathname);
    const measuredSize = source === preview && image?.naturalWidth > 1 && image.naturalHeight > 1
      ? [image.naturalWidth, image.naturalHeight] : null;
    const dimensions = measuredSize || (declaredSize?.slice(1).every(size => Number(size) > 0) ? declaredSize.slice(1) : null);
    return {
      id: identity(preview),
      preview: preview.href,
      url: source.href,
      quality,
      dimensions: dimensions?.join('×') || '',
    };
  }

  const host = document.createElement('div');
  host.id = 'douyin-favorite-stickers-export';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `
    <style>
      :host { all: initial; position: fixed; left: 16px; bottom: 16px; z-index: 2147483647;
        color-scheme: dark; font: 14px/1.5 system-ui, "Microsoft YaHei", sans-serif; color: #f4f5f9; }
      *, *::before, *::after { box-sizing: border-box; }
      [hidden] { display: none !important; }
      button, a { font: inherit; }
      button { padding: 7px 11px; border: 1px solid #414354; border-radius: 8px; background: #262836;
        color: inherit; cursor: pointer; white-space: nowrap; }
      button:hover:not(:disabled) { background: #36384a; }
      button:disabled { opacity: .5; cursor: default; }
      :focus-visible { outline: 2px solid #ffc3d1; outline-offset: 2px; }
      .primary { background: #ff567c; border-color: #ff567c; color: #1e0810; font-weight: 700; }
      .primary:hover:not(:disabled) { background: #ff8aa5; }
      #launcher { box-shadow: 0 3px 14px #0007; }
      section { width: min(430px, calc(100vw - 32px)); max-height: calc(100dvh - 32px);
        display: flex; flex-direction: column; border: 1px solid #454656; border-radius: 15px;
        background: #171823; box-shadow: 0 12px 44px #0009; overflow: auto; }
      header, footer { padding: 12px 14px; }
      header { border-bottom: 1px solid #363747; }
      footer { border-top: 1px solid #363747; }
      h2 { font-size: 17px; font-weight: 700; margin: 0; }
      p { margin: 5px 0 0; }
      .row { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
      .between { justify-content: space-between; }
      .muted { color: #babccb; font-size: 12px; }
      .toolbar { margin-top: 10px; }
      #cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(76px, 1fr));
        gap: 8px; padding: 12px 14px; overflow: auto; max-height: min(43vh, 360px); }
      label { position: relative; display: grid; justify-items: center; gap: 4px; min-width: 0; padding: 5px;
        border-radius: 9px; border: 1px solid #393b4c; background: #222431; cursor: pointer; }
      label:hover { border-color: #a4a7bd; }
      label:has(input:checked) { border-color: #ff7797; background: #3c2435; }
      label input { position: absolute; inset: 4px 4px auto auto; accent-color: #ff7797; margin: 0; }
      label img { display: block; width: 100%; height: 59px; object-fit: contain; }
      label span { color: #d5d6e2; font-size: 11px; white-space: nowrap; }
      #empty { padding: 12px 14px; margin: 0; }
      #status { overflow-wrap: anywhere; }
      #save { color: #ffb0c2; }
    </style>
    <button id="launcher" class="primary" type="button" aria-controls="panel" aria-expanded="false">收藏表情导出</button>
    <section id="panel" aria-labelledby="heading" hidden>
      <header>
        <div class="row between">
          <h2 id="heading">收藏表情导出</h2>
          <button id="close" type="button" aria-label="收起导出面板">收起</button>
        </div>
        <p id="guide" class="muted">在抖音打开「消息」→ 任一私信 → 表情 → 爱心标签。</p>
        <div class="row toolbar">
          <button id="collect" type="button" disabled>滚动收集</button>
          <button id="select" type="button" disabled>全选</button>
          <button id="clearList" type="button" disabled>清空列表</button>
        </div>
      </header>
      <p id="empty" class="muted">打开爱心标签后，收藏表情会出现在这里。</p>
      <div id="cards" hidden></div>
      <footer>
        <div class="row between">
          <span id="count">已选 0 / 0</span>
          <button id="export" class="primary" type="button" disabled>下载所选</button>
        </div>
        <p class="muted">优先使用原图链接。其余保存抖音提供的图片版本，保留格式和动图。</p>
        <p id="status" class="muted" role="status" hidden></p>
        <p><a id="save" hidden>再次保存文件</a></p>
      </footer>
    </section>
  `;
  const ui = Object.fromEntries(Array.from(root.querySelectorAll('[id]'), node => [node.id, node]));
  document.body.append(host);

  // Keep interactions with the exporter inside its shadow tree so the emoji popup can stay open.
  for (const event of ['pointerdown', 'mousedown', 'click', 'keydown']) {
    root.addEventListener(event, e => e.stopPropagation());
  }

  function setOpen(open) {
    ui.launcher.hidden = open;
    ui.launcher.setAttribute('aria-expanded', String(open));
    ui.panel.hidden = !open;
    if (open) discoverPicker();
    (open ? ui.close : ui.launcher).focus();
  }

  function setStatus(message = '') {
    ui.status.textContent = message;
    ui.status.hidden = !message;
  }

  function updateControls() {
    const grid = favoriteGrid();
    const allSelected = entries.size > 0 && selected.size === entries.size;
    ui.guide.textContent = grid
      ? '已打开收藏表情。继续滚动爱心标签，或点击「滚动收集」。'
      : '在抖音打开「消息」→ 任一私信 → 表情 → 爱心标签。';
    ui.collect.disabled = exporting || stopCollecting || (!grid && !collecting);
    ui.collect.textContent = stopCollecting ? '正在停止…' : collecting ? '停止收集' : '滚动收集';
    ui.select.disabled = exporting || !entries.size;
    ui.select.textContent = allSelected ? '取消全选' : '全选';
    ui.clearList.disabled = exporting || collecting || !entries.size;
    ui.export.disabled = exporting || collecting || !selected.size;
    ui.export.textContent = exporting ? '正在下载…' : selected.size > 1 ? '下载 ZIP' : '下载所选';
    ui.count.textContent = `已选 ${selected.size} / ${entries.size}`;
    ui.cards.hidden = !entries.size;
    ui.empty.hidden = Boolean(entries.size);
    ui.empty.textContent = grid
      ? '暂未发现已加载的表情。'
      : '打开爱心标签后，收藏表情会出现在这里。';
  }

  function addPreview(entry) {
    const label = document.createElement('label');
    const image = document.createElement('img');
    image.alt = '';
    image.loading = 'lazy';
    image.referrerPolicy = 'no-referrer';
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.setAttribute('aria-label', `选择表情 ${entry.number}`);
    check.addEventListener('change', () => {
      if (check.checked) selected.add(entry.id);
      else selected.delete(entry.id);
      updateControls();
    });
    const caption = document.createElement('span');
    label.append(image, check, caption);
    ui.cards.append(label);
    Object.assign(entry, { image, check, caption, label });
  }

  function scan() {
    const grid = favoriteGrid();
    for (const card of grid?.querySelectorAll(cardSelector) || []) {
      const item = readCard(card);
      if (!item) continue;
      let entry = entries.get(item.id);
      if (!entry) {
        entry = { ...item, number: entries.size + 1 };
        entries.set(item.id, entry);
        addPreview(entry);
      } else if (item.quality >= entry.quality) {
        Object.assign(entry, item, { dimensions: item.dimensions || entry.dimensions });
      }
      if (entry.image.getAttribute('src') !== item.preview) entry.image.src = item.preview;
      const sourceLabel = ['', '抖音图片版本', '网页大图', '原图链接'][entry.quality];
      entry.caption.textContent = entry.quality === 3 ? sourceLabel : entry.dimensions || sourceLabel;
      entry.label.title = [sourceLabel, entry.dimensions].filter(Boolean).join(' · ');
      entry.check.disabled = exporting;
    }
    updateControls();
  }

  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = window.setTimeout(() => {
      scanTimer = 0;
      discoverPicker();
    }, 100);
  }

  const pickerObserver = new MutationObserver(scheduleScan);
  function discoverPicker() {
    const panels = Array.from(document.querySelectorAll(panelSelector));
    const visiblePicker = panels.find(panel => panel.getClientRects().length &&
      getComputedStyle(panel).visibility !== 'hidden') || panels[0] || null;
    if (picker !== visiblePicker) {
      picker?.removeEventListener('load', scheduleScan, true);
      pickerObserver.disconnect();
      picker = visiblePicker;
      if (picker) {
        picker.addEventListener('load', scheduleScan, true);
        pickerObserver.observe(picker, {
          subtree: true, childList: true, attributes: true,
          attributeFilter: ['class', 'src', 'srcset', 'style', 'aria-selected', 'data-src', ...originalAttributes],
        });
        if (picker.parentElement) pickerObserver.observe(picker.parentElement, { attributes: true });
      }
    }
    scan();
  }

  new MutationObserver(() => {
    if (!picker?.isConnected) scheduleScan();
  }).observe(document.body, { childList: true, subtree: true });
  discoverPicker();

  const pause = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  async function collectByScrolling() {
    if (collecting) {
      stopCollecting = true;
      updateControls();
      return;
    }
    const grid = favoriteGrid();
    if (!grid) return;
    const initialTop = grid.scrollTop;
    let settled = 0;
    let lastHeight = 0;
    let lastCount = -1;
    let reachedEnd = false;
    collecting = true;
    updateControls();
    setStatus('正在滚动收藏面板并收集表情…');
    try {
      grid.scrollTop = 0;
      while (!stopCollecting && favoriteGrid() === grid) {
        await pause(300);
        if (stopCollecting || favoriteGrid() !== grid) break;
        scan();
        const atEnd = grid.scrollTop + grid.clientHeight >= grid.scrollHeight - 2;
        settled = atEnd && grid.scrollHeight === lastHeight && entries.size === lastCount ? settled + 1 : 0;
        if (settled >= 6) {
          reachedEnd = true;
          break;
        }
        lastHeight = grid.scrollHeight;
        lastCount = entries.size;
        grid.scrollTop += Math.max(32, Math.floor(grid.clientHeight * 0.75));
      }
    } finally {
      if (favoriteGrid() === grid) grid.scrollTop = initialTop;
      collecting = false;
      stopCollecting = false;
      setStatus(`${reachedEnd ? '已滚动到底' : '已停止收集'}，当前找到 ${entries.size} 张。`);
      updateControls();
    }
  }

  function requestBytes(url) {
    if (url.protocol === 'blob:' || url.protocol === 'data:') {
      return fetch(url.href).then(response => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.arrayBuffer();
      });
    }
    return new Promise((resolve, reject) => {
      let request;
      const fail = message => {
        clearTimeout(timer);
        reject(new Error(message));
      };
      const timer = setTimeout(() => {
        fail('请求超时');
        request?.abort();
      }, 20000);
      try {
        request = GM_xmlhttpRequest({
          method: 'GET',
          url: url.href,
          anonymous: true,
          responseType: 'arraybuffer',
          onload(response) {
            if (response.status !== 200) {
              fail(`HTTP ${response.status}`);
              return;
            }
            if ((response.finalUrl && !mediaUrl(response.finalUrl)) || !response.response?.byteLength) {
              fail('图片响应无效');
              return;
            }
            clearTimeout(timer);
            resolve(response.response);
          },
          onerror: () => fail('无法连接图片服务器'),
          onabort: () => fail('请求已取消'),
          ontimeout: () => fail('请求超时'),
        });
      } catch (error) {
        fail(error.message);
      }
    });
  }

  function imageExtension(bytes) {
    const is = (offset, ...values) => values.every((value, i) => bytes[offset + i] === value);
    const text = (offset, length) => String.fromCharCode(...bytes.subarray(offset, offset + length));
    if (is(0, 137, 80, 78, 71, 13, 10, 26, 10)) return 'png';
    if (is(0, 255, 216, 255)) return 'jpg';
    if (['GIF87a', 'GIF89a'].includes(text(0, 6))) return 'gif';
    if (text(0, 4) === 'RIFF' && text(8, 4) === 'WEBP') return 'webp';
    if (text(4, 4) === 'ftyp') {
      const brands = text(8, 40);
      if (/avif|avis/.test(brands)) return 'avif';
      if (/heic|heix|hevc|hevx/.test(brands)) return 'heic';
    }
    if (is(0, 66, 77)) return 'bmp';
    if (is(0, 73, 73, 42, 0) || is(0, 77, 77, 0, 42)) return 'tif';
    if (is(0, 0, 0, 1, 0)) return 'ico';
    throw new Error('服务器返回的内容无法识别为图片');
  }

  const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
    return value >>> 0;
  });

  function crc32(bytes) {
    let value = 0xffffffff;
    for (const byte of bytes) value = (value >>> 8) ^ crcTable[(value ^ byte) & 0xff];
    return (value ^ 0xffffffff) >>> 0;
  }

  // ZIP store records wrap each image verbatim. The blob is built from the original byte arrays.
  function makeZip(files) {
    const locals = [];
    const directory = [];
    const encoder = new TextEncoder();
    let offset = 0;
    let directorySize = 0;
    for (const { filename, bytes } of files) {
      const name = encoder.encode(filename);
      const crc = crc32(bytes);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(6, 0x0800, true);
      local.setUint16(12, 0x0021, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, bytes.length, true);
      local.setUint32(22, bytes.length, true);
      local.setUint16(26, name.length, true);
      locals.push(local.buffer, name, bytes);

      const record = new DataView(new ArrayBuffer(46));
      record.setUint32(0, 0x02014b50, true);
      record.setUint16(4, 20, true);
      record.setUint16(6, 20, true);
      record.setUint16(8, 0x0800, true);
      record.setUint16(14, 0x0021, true);
      record.setUint32(16, crc, true);
      record.setUint32(20, bytes.length, true);
      record.setUint32(24, bytes.length, true);
      record.setUint16(28, name.length, true);
      record.setUint32(42, offset, true);
      directory.push(record.buffer, name);
      offset += local.byteLength + name.length + bytes.length;
      directorySize += record.byteLength + name.length;
    }
    if (files.length >= 0xffff || offset + directorySize >= 0xffffffff) {
      throw new Error('ZIP 超过大小上限，请分批选择。');
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, directorySize, true);
    end.setUint32(16, offset, true);
    return new Blob([...locals, ...directory, end.buffer], { type: 'application/zip' });
  }

  function clearDownload() {
    if (downloadUrl) URL.revokeObjectURL(downloadUrl);
    downloadUrl = '';
    ui.save.removeAttribute('href');
    ui.save.hidden = true;
  }

  async function exportSelected() {
    if (exporting || collecting || !selected.size) return;
    const items = Array.from(entries.values()).filter(entry => selected.has(entry.id));
    exporting = true;
    for (const entry of entries.values()) entry.check.disabled = true;
    updateControls();
    setStatus(`正在下载 0 / ${items.length}…`);
    try {
      const results = new Array(items.length);
      let next = 0;
      let finished = 0;
      async function downloadBatch() {
        while (next < items.length) {
          const index = next++;
          const entry = items[index];
          try {
            const bytes = new Uint8Array(await requestBytes(new URL(entry.url)));
            const extension = imageExtension(bytes);
            const filename = `douyin-sticker-${String(entry.number).padStart(3, '0')}.${extension}`;
            results[index] = { file: { bytes, filename } };
          } catch (error) {
            results[index] = { error: { entry, reason: error.message } };
          }
          finished++;
          setStatus(`正在下载 ${finished} / ${items.length}…`);
        }
      }
      await Promise.all(Array.from({ length: Math.min(3, items.length) }, downloadBatch));
      const files = results.flatMap(result => result.file ? [result.file] : []);
      const errors = results.flatMap(result => result.error ? [result.error] : []);
      if (files.length) {
        const single = items.length === 1;
        const file = single ? new Blob([files[0].bytes], { type: 'application/octet-stream' }) : makeZip(files);
        clearDownload();
        downloadUrl = URL.createObjectURL(file);
        ui.save.href = downloadUrl;
        const date = new Date().toLocaleDateString('sv-SE');
        ui.save.download = single ? files[0].filename : `douyin-stickers-${date}.zip`;
        ui.save.hidden = false;
        ui.save.click();
      }
      if (errors.length) {
        const reasons = [...new Set(errors.map(error => error.reason))].slice(0, 3).join('、');
        const failed = new Set(errors.map(error => error.entry.id));
        selected.clear();
        for (const entry of entries.values()) {
          entry.check.checked = failed.has(entry.id);
          if (entry.check.checked) selected.add(entry.id);
        }
        setStatus(`已准备 ${files.length} 张，失败 ${errors.length} 张（${reasons}）。失败项已保留勾选，可重新打开收藏后重试。`);
      } else {
        setStatus(`已准备 ${files.length} 张。若浏览器没有开始下载，点击「再次保存文件」。`);
      }
    } catch (error) {
      setStatus(error.message || '导出失败。');
    } finally {
      exporting = false;
      for (const entry of entries.values()) entry.check.disabled = false;
      updateControls();
    }
  }

  ui.launcher.addEventListener('click', () => setOpen(true));
  ui.close.addEventListener('click', () => setOpen(false));
  ui.collect.addEventListener('click', collectByScrolling);
  ui.select.addEventListener('click', () => {
    const check = selected.size !== entries.size;
    selected.clear();
    for (const entry of entries.values()) {
      entry.check.checked = check;
      if (check) selected.add(entry.id);
    }
    updateControls();
  });
  ui.clearList.addEventListener('click', () => {
    entries.clear();
    selected.clear();
    ui.cards.replaceChildren();
    clearDownload();
    setStatus();
    updateControls();
  });
  ui.export.addEventListener('click', exportSelected);
  root.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !ui.panel.hidden) setOpen(false);
  });
  GM_registerMenuCommand('打开收藏表情导出', () => setOpen(true));
})();
