/**
 * Icons - 線條圖示（取代 emoji）。HTML 中以 <span data-icon="name"> 標示，載入時自動填入 SVG。
 */

const Icons = {
  _paths: {
    logo:     '<path d="M4 19V9M10 19V5M16 19v-7M22 19H2"/>',
    folder:   '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    cloud:    '<path d="M7 18a5 5 0 1 1 .9-9.9A6 6 0 0 1 19 10a4 4 0 0 1-1 7.9z"/>',
    upload:   '<path d="M12 16V4M7 9l5-5 5 5M4 20h16"/>',
    download: '<path d="M12 4v12M7 11l5 5 5-5M4 20h16"/>',
    chevron:  '<path d="M6 9l6 6 6-6"/>',
    search:   '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
    plus:     '<path d="M12 5v14M5 12h14"/>',
    close:    '<path d="M6 6l12 12M18 6L6 18"/>',
    trash:    '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>',
    undo:     '<path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
    redo:     '<path d="M15 14l5-5-5-5"/><path d="M20 9H9a5 5 0 0 0 0 10h3"/>',
    check:    '<path d="M5 12l5 5 9-10"/>',
    logout:   '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l5-5-5-5M15 12H3"/>',
    more:     '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
    edit:     '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
    split:    '<path d="M6 3v6a4 4 0 0 0 4 4h8M14 9l4 4-4 4"/>',
    arrowIn:  '<path d="M19 12H5M11 6l-6 6 6 6"/>',
    arrowOut: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    list:     '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    file:     '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/>'
  },

  svg(name, size = 16) {
    const body = this._paths[name] || '';
    return `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
  },

  /** 將 root 內所有 [data-icon] 填入 SVG */
  hydrate(root = document) {
    root.querySelectorAll('[data-icon]').forEach(el => {
      if (el.dataset.iconDone) return;
      el.innerHTML = this.svg(el.dataset.icon, el.classList.contains('open-card-icon') ? 22 : (el.classList.contains('brand-mark') ? 18 : 16));
      el.dataset.iconDone = '1';
    });
  }
};

document.addEventListener('DOMContentLoaded', () => Icons.hydrate());
