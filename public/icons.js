// One consistent line-icon set, drawn as SVG paths on a 24x24 grid (colour follows the text).
const P = {
  home: 'M3 11l9-7 9 7M5 9.5V20h5v-6h4v6h5V9.5',
  compose: 'M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z',
  calendar: 'M4 5h16a1 1 0 011 1v14a1 1 0 01-1 1H4a1 1 0 01-1-1V6a1 1 0 011-1zM3 10h18M8 3v4M16 3v4',
  queue: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  upload: 'M12 16V4M7 9l5-5 5 5M4 16v3a2 2 0 002 2h12a2 2 0 002-2v-3',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  approve: 'M9 12l2 2 4-4M12 3a9 9 0 100 18 9 9 0 000-18z',
  library: 'M4 4h6v16H4zM14 4h6v7h-6zM14 15h6v5h-6z',
  link: 'M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3A4 4 0 0011 18.700l1-1',
  flag: 'M5 21V4M5 4h11l-2 4 2 4H5',
  inbox: 'M4 13l3-8h10l3 8v6a1 1 0 01-1 1H5a1 1 0 01-1-1zM4 13h5l1 2h4l1-2h5',
  bolt: 'M13 3L5 14h6l-1 7 8-11h-6z',
  radar: 'M12 3a9 9 0 109 9M12 7a5 5 0 105 5M12 12l7-7',
  star: 'M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8L3.500 9.700l5.9-.8z',
  chart: 'M4 20V4M4 20h16M8 16v-4M12 16V8M16 16v-6',
  compare: 'M7 4L3 8l4 4M3 8h14M17 12l4 4-4 4M21 16H7',
  report: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6',
  plug: 'M9 3v5M15 3v5M6 8h12v3a6 6 0 01-12 0zM12 17v4',
  settings: 'M4 7h10M18 7h2M4 17h4M12 17h8M16 5a2 2 0 100 4 2 2 0 000-4zM10 15a2 2 0 100 4 2 2 0 000-4z',
  search: 'M11 4a7 7 0 100 14 7 7 0 000-14zM20 20l-4-4',
  plus: 'M12 5v14M5 12h14',
  menu: 'M4 7h16M4 12h16M4 17h16',
  close: 'M6 6l12 12M18 6L6 18',
  moon: 'M20 14.500A8 8 0 019.500 4a8 8 0 1010.500 10.500z',
  bulb: 'M9 18h6M10 21h4M12 3a6 6 0 00-4 10.500c.8.8 1 1.5 1 2.500h6c0-1 .2-1.700 1-2.500A6 6 0 0012 3z',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  alert: 'M12 4l9 16H3zM12 10v4M12 17h.01',
  clock: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 7v5l3 2',
  send: 'M21 3L10 14M21 3l-7 18-4-7-7-4z',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  trend: 'M3 17l6-6 4 4 8-8M15 7h6v6',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4',
  hash: 'M9 4L7 20M17 4l-2 16M4 9h17M3 15h17',
  smile: 'M12 3a9 9 0 100 18 9 9 0 000-18zM8.5 14.5a4.5 4.5 0 007 0M9 9.5h.01M15 9.5h.01',
};
const NS = 'http://www.w3.org/2000/svg';
export function icon(name, size) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('class', 'i'); svg.setAttribute('aria-hidden', 'true');
  if (size) { svg.style.width = size + 'px'; svg.style.height = size + 'px'; }
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', P[name] || P.file);
  if (name === 'more' || name === 'queue') path.setAttribute('stroke-width', '2.6');
  svg.append(path);
  return svg;
}
