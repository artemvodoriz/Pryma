interface IconEntry {
  tabler: string;
  /** Default stroke-width for Tabler (omitted when CSS controls it). */
  tablerStroke?: number;
  /** True when the Tabler glyph is pure fill (like play/stop). */
  tablerFillOnly?: boolean;
}

const ICON_DEFS = {
  // Tools
  pencil: {
    tabler:
      '<path d="M4 20h4l10.5 -10.5a2.828 2.828 0 1 0 -4 -4l-10.5 10.5v4" /><path d="M13.5 6.5l4 4" />',
  },
  eraser: {
    tabler:
      '<path d="m11.607 6.535l-7.779 7.779a2 2 0 0 0 0 2.828l1.536 1.536a2 2 0 0 0 1.414.585h6.243M11.607 6.535l2.12-2.12a2 2 0 0 1 2.83 0l4.242 4.242a2 2 0 0 1 0 2.828l-2.121 2.122m-7.071-7.072l7.07 7.072m0 0l-5.656 5.656m0 0H20" />',
  },
  airbrush: {
    tabler:
      '<g transform="translate(12, 12) scale(0.055) translate(27.12, 12.48) rotate(-45) translate(-246.8, -246.8)" style="stroke:currentColor;stroke-width:10;stroke-linejoin:round"><path d="M481.173,183.602c-7.911-7.901-18.841-12.434-30.005-12.434l-241.027,0.009v-14.563c19.507-9.367,33.08-29.135,33.08-52.226 V60.404c0-7.787-6.329-14.108-14.106-14.108H141.16c-7.792,0-14.108,6.322-14.108,14.108v43.984 c0,23.091,13.573,42.87,33.099,52.235v14.554h-48.133c-1.773,0-3.532,0.382-5.141,1.115L43.12,201.128H12.494 C5.598,201.128,0,206.726,0,213.624c0,6.899,5.598,12.498,12.494,12.498H43.12l63.721,28.851c1.626,0.731,3.385,1.113,5.159,1.113 h142.106v25.865c0,9.229,5.044,17.201,12.498,21.53v7.289c0,19.015-15.474,34.482-34.498,34.482 c-32.788,0-59.456,26.678-59.456,59.476v30.087c0,6.901,5.598,12.498,12.493,12.498c6.9,0,12.499-5.597,12.499-12.498v-30.087 c0-19.016,15.459-34.481,34.465-34.481c32.806,0,59.494-26.678,59.494-59.476v-7.289c7.436-4.33,12.494-12.302,12.494-21.53v-25.855 H451.15c11.342,0,21.984-4.41,30.023-12.442c8.024-8.021,12.434-18.678,12.434-30.054 C493.607,202.437,489.083,191.501,481.173,183.602z M463.501,225.982c-3.254,3.256-7.746,5.118-12.352,5.118l-336.449-0.009 l-38.583-17.458l38.602-17.461l336.448-0.007c4.588,0,9.08,1.862,12.334,5.11c3.254,3.247,5.109,7.736,5.109,12.365 C468.611,218.237,466.755,222.736,463.501,225.982z" /></g>',
    tablerFillOnly: true,
  },
  bucket: {
    tabler:
      '<path d="M5 16l1.465 1.638a2 2 0 1 1 -3.015 .099l1.55 -1.737" /><path d="M13.737 9.737c2.299 -2.3 3.23 -5.095 2.081 -6.245c-1.15 -1.15 -3.945 -.217 -6.244 2.082c-2.3 2.299 -3.231 5.095 -2.082 6.244c1.15 1.15 3.946 .218 6.245 -2.081" /><path d="M7.492 11.818c.362 .362 .768 .676 1.208 .934l6.895 4.047c1.078 .557 2.255 -.075 3.692 -1.512c1.437 -1.437 2.07 -2.614 1.512 -3.692c-.372 -.718 -1.72 -3.017 -4.047 -6.895a6.015 6.015 0 0 0 -.934 -1.208" />',
  },
  bucketRoller: {
    tabler:
      '<path d="M5 5a2 2 0 0 1 2 -2h10a2 2 0 0 1 2 2v2a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2l0 -2" /><path d="M19 6h1a2 2 0 0 1 2 2a5 5 0 0 1 -5 5l-5 0v2" /><path d="M10 16a1 1 0 0 1 1 -1h2a1 1 0 0 1 1 1v4a1 1 0 0 1 -1 1h-2a1 1 0 0 1 -1 -1l0 -4" />',
  },
  eyedropper: {
    tabler:
      '<path d="m14 13l-5 5l-5 2l2-5l5-5M9 8l7 7m-2-2l1 1l4-4a3.536 3.536 0 0 0-5-5l-4 4l1 1" />',
  },
  move: {
    tabler:
      '<path d="M18 9l3 3l-3 3" /><path d="M15 12h6" /><path d="M6 9l-3 3l3 3" /><path d="M3 12h6" /><path d="M9 18l3 3l3 -3" /><path d="M12 15v6" /><path d="M15 6l-3 -3l-3 3" /><path d="M12 3v6" />',
  },
  marquee: {
    tabler:
      '<path d="M4 6a2 2 0 0 1 2 -2m3 0h1.5m3 0h1.5m3 0a2 2 0 0 1 2 2m0 3v1.5m0 3v1.5m0 3a2 2 0 0 1 -2 2m-3 0h-1.5m-3 0h-1.5m-3 0a2 2 0 0 1 -2 -2m0 -3v-1.5m0 -3v-1.5m0 -3" />',
  },
  lasso: {
    tabler:
      '<path d="M4.028 13.252c-.657 -.972 -1.028 -2.078 -1.028 -3.252c0 -3.866 4.03 -7 9 -7s9 3.134 9 7s-4.03 7 -9 7c-1.913 0 -3.686 -.464 -5.144 -1.255" /><path d="M3 15a2 2 0 1 0 4 0a2 2 0 1 0 -4 0" /><path d="M5 17c0 1.42 .316 2.805 1 4" />',
  },
  lassoPoly: {
    tabler:
      '<path d="M4.028 13.252l-1.028 -3.252l2 -7l7 5l8 -3l1 9l-9 3l-5.144 -1.255" /><path d="M3 15a2 2 0 1 0 4 0a2 2 0 1 0 -4 0" /><path d="M5 17c0 1.42 .316 2.805 1 4" />',
  },
  wand: {
    tabler:
      '<g transform="translate(24, 0) scale(-1, 1)"><path stroke-linecap="round" stroke-linejoin="round" d="M14.0002 7.00004L16.8286 9.82846M3.69763 19.5653L4.26331 20.131C4.65933 20.527 4.85734 20.7251 5.08567 20.7992C5.28651 20.8645 5.50286 20.8645 5.7037 20.7992C5.93203 20.7251 6.13004 20.527 6.52606 20.131L20.0828 6.57427C20.4788 6.17825 20.6768 5.98025 20.751 5.75192C20.8163 5.55107 20.8163 5.33473 20.751 5.13388C20.6768 4.90555 20.4788 4.70755 20.0828 4.31153L19.5171 3.74584C19.1211 3.34983 18.9231 3.15182 18.6948 3.07763C18.4939 3.01237 18.2776 3.01237 18.0767 3.07763C17.8484 3.15182 17.6504 3.34983 17.2544 3.74585L3.69763 17.3026C3.30161 17.6986 3.1036 17.8966 3.02941 18.125C2.96415 18.3258 2.96415 18.5422 3.02941 18.743C3.1036 18.9713 3.30161 19.1693 3.69763 19.5653Z" /></g>',
  },
  shapes: {
    tabler:
      '<path d="M3 10a7 7 0 1 0 14 0a7 7 0 1 0 -14 0" /><path d="M12 12h9v9h-9z" />',
  },
  pen: {
    tabler:
      '<g transform="rotate(-90 12 12)"><path stroke-linecap="round" stroke-linejoin="round" d="M4 4L6.81877 13.8657C7.51796 16.3128 9.45494 18 12 18C12.575 18 13.1499 17.8953 13.7037 17.7037L15.5858 19.5858C16.3668 20.3668 17.6332 20.3668 18.4142 19.5858L19.5858 18.4142C20.3668 17.6332 20.3668 16.3668 19.5858 15.5858L17.7083 13.7083C17.8964 13.1601 18 12.5852 18 12C18 9.45494 16.3128 7.51796 13.8657 6.81877L4 4ZM4 4L11.2929 11.2929M11.2929 11.2929C11.1119 11.4739 11 11.7239 11 12C11 12.5523 11.4477 13 12 13C12.5523 13 13 12.5523 13 12C13 11.4477 12.5523 11 12 11C11.7239 11 11.4739 11.1119 11.2929 11.2929Z" /></g>',
  },
  text: {
    tabler:
      '<path d="M6 4v2" /><path d="M18 4v2" /><path d="M6 5h12" /><path d="M12 5v15" /><path d="M9 20h6" />',
  },
  alignLeft: {
    tabler:
      '<path d="M4 6l16 0" /><path d="M4 12l10 0" /><path d="M4 18l14 0" />',
  },
  alignCenter: {
    tabler:
      '<path d="M4 6l16 0" /><path d="M8 12l8 0" /><path d="M6 18l12 0" />',
  },
  alignRight: {
    tabler:
      '<path d="M4 6l16 0" /><path d="M10 12l10 0" /><path d="M6 18l14 0" />',
  },
  alignJustify: {
    tabler:
      '<path d="M4 6l16 0" /><path d="M4 12l16 0" /><path d="M4 18l12 0" />',
  },
  shapeRect: {
    tabler: '<path d="M4 5a1 1 0 0 1 1 -1h14a1 1 0 0 1 1 1v14a1 1 0 0 1 -1 1h-14a1 1 0 0 1 -1 -1z" />',
  },
  shapeEllipse: {
    tabler: '<path d="M12 12m-8 0a8 8 0 1 0 16 0a8 8 0 1 0 -16 0" />',
  },
  shapeTriangle: {
    tabler: '<path d="M12 4l9 16h-18z" />',
  },
  shapePolygon: {
    tabler: '<path d="M12 3l8 4.5v9l-8 4.5l-8 -4.5v-9z" />',
  },
  shapeStar: {
    tabler:
      '<path d="M12 17.75l-6.172 3.245l1.179 -6.873l-5 -4.867l6.9 -1l3.086 -6.253l3.086 6.253l6.9 1l-5 4.867l1.179 6.873z" />',
  },
  shapeLine: {
    tabler: '<path d="M4 20l16 -16" />',
  },
  boolUnion: {
    tabler:
      '<path d="M4 5a1 1 0 0 1 1 -1h9a1 1 0 0 1 1 1v4h4a1 1 0 0 1 1 1v9a1 1 0 0 1 -1 1h-9a1 1 0 0 1 -1 -1v-4h-4a1 1 0 0 1 -1 -1z" />',
  },
  boolSubtract: {
    tabler:
      '<path d="M4 4h10v6h-4v4h-6z" /><path d="M10 10h10v10h-10z" stroke-dasharray="2.5 2.5" />',
  },
  boolIntersect: {
    tabler:
      '<path d="M4 4h10v6h-4v4h-6z" stroke-dasharray="2.5 2.5" /><path d="M10 10h10v10h-10z" stroke-dasharray="2.5 2.5" /><path d="M10 10h4v4h-4z" fill="currentColor" stroke="none" />',
  },
  boolExclude: {
    tabler:
      '<path d="M4 4h10v6h-4v4h-6z" /><path d="M10 10h10v10h-10z" /><path d="M10 10h4v4h-4z" fill="none" stroke="none" />',
  },
  smartObject: {
    tabler:
      '<path d="M12 3l8 4.5l0 9l-8 4.5l-8 -4.5l0 -9l8 -4.5" /><path d="M12 12l8 -4.5" /><path d="M12 12l0 9" /><path d="M12 12l-8 -4.5" />',
  },
  smartLinked: {
    tabler:
      '<path d="M9 15l6 -6" /><path d="M11 6l.463 -.536a5 5 0 0 1 7.071 7.072l-.534 .464" /><path d="M13 18l-.397 .534a5.068 5.068 0 0 1 -7.127 0a4.972 4.972 0 0 1 0 -7.071l.524 -.463" />',
  },
  smartShared: {
    tabler:
      '<path d="M20 11a8.1 8.1 0 0 0 -15.5 -2m-.5 -4v4h4" /><path d="M4 13a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4" />',
  },
  shapePanel: {
    tabler:
      '<path d="M5 17a2 2 0 1 0 4 0a2 2 0 1 0 -4 0" /><path d="M15 7a2 2 0 1 0 4 0a2 2 0 1 0 -4 0" /><path d="M7 15c0 -4 2 -8 8 -8" /><path d="M12 7h3" />',
  },
  warpGrid: {
    tabler:
      '<path d="M4 6c5 -2 11 2 16 0v12c-5 2 -11 -2 -16 0z" /><path d="M4 12c5 -2 11 2 16 0" /><path d="M9.5 5.4v12" /><path d="M14.5 6.6v12" />',
  },
  rasterize: {
    tabler:
      '<path d="M4 4h4v4h-4z" /><path d="M10 4h4v4h-4z" /><path d="M16 4h4v4h-4z" /><path d="M4 10h4v4h-4z" /><path d="M10 10h4v4h-4z" /><path d="M4 16h4v4h-4z" />',
  },
  crop: {
    tabler:
      '<path d="M8 5v10a1 1 0 0 0 1 1h10" /><path d="M5 8h10a1 1 0 0 1 1 1v10" />',
  },
  zoom: {
    tabler:
      '<path d="M3 10a7 7 0 1 0 14 0a7 7 0 1 0 -14 0" /><path d="M7 10l6 0" /><path d="M10 7l0 6" /><path d="M21 21l-6 -6" />',
  },

  // Visibility & Layers
  eyeOpen: {
    tabler:
      '<path d="M10 12a2 2 0 1 0 4 0a2 2 0 0 0 -4 0"/><path d="M21 12c-2.4 4 -5.4 6 -9 6c-3.6 0 -6.6 -2 -9 -6c2.4 -4 5.4 -6 9 -6c3.6 0 6.6 2 9 6"/>',
  },
  eyeClosed: {
    tabler:
      '<path d="M21 9c-2.4 2.667 -5.4 4 -9 4c-3.6 0 -6.6 -1.333 -9 -4"/><path d="M3 15l2.5 -3.8"/><path d="M21 14.976l-2.492 -3.776"/><path d="M9 17l.5 -4"/><path d="M15 17l-.5 -4"/>',
  },
  eyeSlash: {
    tabler:
      '<path d="M10.585 10.587a2 2 0 0 0 2.829 2.828" /><path d="M16.681 16.673a8.717 8.717 0 0 1 -4.681 1.327c-3.6 0 -6.6 -2 -9 -6c1.272 -2.12 2.712 -3.678 4.32 -4.674m2.86 -1.146a9.055 9.055 0 0 1 1.82 -.18c3.6 0 6.6 2 9 6c-.666 1.11 -1.379 2.067 -2.138 2.87" /><path d="M3 3l18 18" />',
  },
  eyeOnion: {
    tabler:
      '<path d="M10 12a2 2 0 1 0 4 0a2 2 0 0 0 -4 0"/><path d="M21 12h.01"/><path d="M3 12h.01"/><path d="M5 15h.01"/><path d="M5 9h.01"/><path d="M19 15h.01"/><path d="M12 18h.01"/><path d="M12 6h.01"/><path d="M8 17h.01"/><path d="M8 7h.01"/><path d="M16 17h.01"/><path d="M16 7h.01"/><path d="M19 9h.01"/>',
  },
  eyeEdit: {
    tabler:
      '<path d="M10 12a2 2 0 1 0 4 0a2 2 0 0 0 -4 0"/><path d="M11.192 17.966c-3.242 -.28 -5.972 -2.269 -8.192 -5.966c2.4 -4 5.4 -6 9 -6c3.326 0 6.14 1.707 8.442 5.122"/><path d="M18.42 15.61a2.1 2.1 0 0 1 2.97 2.97l-3.39 3.42h-3v-3l3.42 -3.39"/>',
  },
  eyeTimelineOnion: {
    tabler:
      '<path d="M10 12a2 2 0 1 0 4 0a2 2 0 0 0 -4 0" /><path d="M11.669 17.994q -5.18 -.18 -8.669 -5.994q 3.6 -6 9 -6t 9 6" /><path d="M19 22.5a4.75 4.75 0 0 1 3.5 -3.5a4.75 4.75 0 0 1 -3.5 -3.5a4.75 4.75 0 0 1 -3.5 3.5a4.75 4.75 0 0 1 3.5 3.5" />',
  },
  eyeDotted: {
    tabler:
      '<path d="M10 12a2 2 0 1 0 4 0a2 2 0 0 0 -4 0"/><path d="M21 12h.01"/><path d="M3 12h.01"/><path d="M5 15h.01"/><path d="M5 9h.01"/><path d="M19 15h.01"/><path d="M12 18h.01"/><path d="M12 6h.01"/><path d="M8 17h.01"/><path d="M8 7h.01"/><path d="M16 17h.01"/><path d="M16 7h.01"/><path d="M19 9h.01"/>',
  },
  lock: {
    tabler:
      '<path d="M5 13a2 2 0 0 1 2 -2h10a2 2 0 0 1 2 2v6a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2v-6z"/><path d="M11 16a1 1 0 1 0 2 0a1 1 0 0 0 -2 0"/><path d="M8 11v-4a4 4 0 1 1 8 0v4"/>',
    tablerStroke: 2,
  },
  alphaLock: {
    tabler:
      '<path d="M4 4h4v4h-4z" fill="currentColor" stroke="none"/><path d="M12 4h4v4h-4z" fill="currentColor" stroke="none"/><path d="M8 8h4v4h-4z" fill="currentColor" stroke="none"/><path d="M16 8h4v4h-4z" fill="currentColor" stroke="none"/><path d="M4 12h4v4h-4z" fill="currentColor" stroke="none"/><path d="M12 12h4v4h-4z" fill="currentColor" stroke="none"/><path d="M8 16h4v4h-4z" fill="currentColor" stroke="none"/><path d="M16 16h4v4h-4z" fill="currentColor" stroke="none"/>',
    tablerFillOnly: true,
  },
  folder: {
    tabler:
      '<path d="M5 4h4l3 3h7a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-11a2 2 0 0 1 2 -2"/>',
  },
  folderOpen: {
    tabler:
      '<path d="M5 4h4l3 3h7a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-11a2 2 0 0 1 2 -2"/><path d="M9.5 12l2.5 2.5l2.5 -2.5"/>',
  },
  folderPlus: {
    tabler:
      '<path d="M12 19h-7a2 2 0 0 1 -2 -2v-11a2 2 0 0 1 2 -2h4l3 3h7a2 2 0 0 1 2 2v3.5"/><path d="M16 19h6"/><path d="M19 16v6"/>',
  },
  plusSquare: {
    tabler:
      '<path d="M9 12h6"/><path d="M12 9v6"/><path d="M3 5a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2z"/>',
  },
  trash: {
    tabler:
      '<path d="M4 7l16 0"/><path d="M10 11l0 6"/><path d="M14 11l0 6"/><path d="M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2 -2l1 -12"/><path d="M9 7v-3a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v3"/>',
  },
  layersPanel: {
    tabler:
      '<path d="M12 4l-8 4l8 4l8 -4l-8 -4"/><path d="M4 12l8 4l8 -4"/><path d="M4 16l8 4l8 -4"/>',
  },
  maskArrow: {
    tabler: '<path d="M6 6h6a3 3 0 0 1 3 3v10l-4 -4m8 0l-4 4"/>',
  },
  maskFrame: {
    tabler: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="12" cy="12" r="3.5"/>',
  },
  warning: {
    tabler:
      '<path d="M12 9v4"/><path d="M10.363 3.591l-8.106 13.534a1.914 1.914 0 0 0 1.636 2.871h16.214a1.914 1.914 0 0 0 1.636 -2.87l-8.106 -13.536a1.914 1.914 0 0 0 -3.274 0z"/><path d="M12 16h.01"/>',
  },

  // Navigation & Playback
  chevronUp: {
    tabler: '<path d="M6 15l6 -6l6 6"/>',
    tablerStroke: 1.75,
  },
  chevronDown: {
    tabler: '<path d="M6 9l6 6l6 -6"/>',
    tablerStroke: 1.75,
  },
  chevronLeft: {
    tabler: '<path d="M15 6l-6 6l6 6"/>',
    tablerStroke: 2,
  },
  chevronRight: {
    tabler: '<path d="M9 6l6 6l-6 6"/>',
    tablerStroke: 2,
  },
  skipStart: {
    tabler: '<path d="M20 5v14l-12 -7z"/><path d="M4 5l0 14"/>',
    tablerStroke: 2,
  },
  skipEnd: {
    tabler: '<path d="M4 5v14l12 -7z"/><path d="M20 5l0 14"/>',
    tablerStroke: 2,
  },
  play: {
    tabler: '<path d="M7 5v14l11 -7z"/>',
    tablerFillOnly: true,
  },
  playBack: {
    tabler: '<path d="M17 5v14l-11 -7z"/>',
    tablerFillOnly: true,
  },
  stop: {
    tabler: '<rect x="6" y="6" width="12" height="12" rx="1.5"/>',
    tablerFillOnly: true,
  },

  // Timeline & Keyframes
  timelineFab: {
    tabler:
      '<path d="M4 4m0 2a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2z"/><path d="M8 4l0 16"/><path d="M16 4l0 16"/><path d="M4 8l4 0"/><path d="M4 16l4 0"/><path d="M4 12l16 0"/><path d="M16 8l4 0"/><path d="M16 16l4 0"/>',
    tablerStroke: 1.75,
  },
  opacityKey: {
    tabler:
      '<circle cx="12" cy="12" r="8" stroke-width="2"/><path d="M12 4a8 8 0 0 0 0 16z" fill="currentColor" stroke="none"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" fill-opacity="0.25" stroke="none"/>',
  },
  levelsKey: {
    tabler:
      '<path d="M4 18v-5"/><path d="M9 18v-9"/><path d="M14 18v-12"/><path d="M19 18v-7"/><path d="M3 18h18"/>',
    tablerStroke: 2,
  },
  hsbKey: {
    tabler:
      '<circle cx="12" cy="8" r="4"/><circle cx="8.5" cy="15" r="4"/><circle cx="15.5" cy="15" r="4"/>',
    tablerStroke: 2,
  },

  // Common UI & Panels
  link: {
    tabler:
      '<path d="M9 15l6 -6"/><path d="M11 6l.463 -.536a5 5 0 0 1 7.071 7.072l-.534 .464"/><path d="M13 18l-.397 .534a5.068 5.068 0 0 1 -7.127 0a4.972 4.972 0 0 1 0 -7.071l.524 -.463"/>',
    tablerStroke: 1.75,
  },
  unlink: {
    tabler:
      '<path d="M9 15l3 -3m2 -2l1 -1"/><path d="M11 6l.463 -.536a5 5 0 0 1 7.071 7.072l-.534 .464"/><path d="M3 3l18 18"/><path d="M13 18l-.397 .534a5.068 5.068 0 0 1 -7.127 0a4.972 4.972 0 0 1 0 -7.071l.524 -.463"/>',
    tablerStroke: 1.75,
  },
  palette: {
    tabler:
      '<path d="M12 21a9 9 0 0 1 0 -18c4.97 0 9 3.582 9 8c0 1.06 -.474 2.078 -1.318 2.828c-.844 .75 -1.989 1.172 -3.182 1.172h-2.5a2 2 0 0 0 -1 3.75a1.3 1.3 0 0 1 -1 2.25"/><path d="M8.5 10.5m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"/><path d="M12.5 7.5m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"/><path d="M16.5 10.5m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"/>',
  },
  dynamicPalette: {
    tabler:
      '<circle cx="12" cy="5.5" r="2.2"/><circle cx="6.2" cy="12" r="2.8"/><circle cx="17.8" cy="11.5" r="2"/><circle cx="12" cy="18.5" r="2.4"/><path d="M10.4 7.1l-2.4 2.7"/><path d="M13.6 7.1l2.7 2.8"/><path d="M8.1 14.1l2.3 2.7"/><path d="M16.3 13.1l-2.7 3.6"/>',
    tablerStroke: 1.75,
  },
  historyPanel: {
    tabler: '<path d="M12 8l0 4l2 2"/><path d="M3.05 11a9 9 0 1 1 .5 4m-.5 5v-5h5"/>',
  },
  undo: {
    tabler:
      '<path d="M9 14l-4 -4l4 -4" /><path d="M5 10h11a4 4 0 1 1 0 8h-1" />',
    tablerStroke: 2,
  },
  redo: {
    tabler:
      '<path d="M15 14l4 -4l-4 -4" /><path d="M19 10h-11a4 4 0 1 0 0 8h1" />',
    tablerStroke: 2,
  },
  refboardPanel: {
    tabler:
      '<path d="M15 8h.01" /><path d="M3 6a3 3 0 0 1 3 -3h12a3 3 0 0 1 3 3v12a3 3 0 0 1 -3 3h-12a3 3 0 0 1 -3 -3v-12z" /><path d="M3 16l5 -5c.928 -.893 2.072 -.893 3 0l5 5" /><path d="M14 14l1 -1c.928 -.893 2.072 -.893 3 0l3 3" />',
    tablerStroke: 1.75,
  },
  edit: {
    tabler:
      '<path d="M7 7h-1a2 2 0 0 0 -2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2 -2v-1" /><path d="M20.385 6.585a2.1 2.1 0 0 0 -2.97 -2.97l-8.415 8.385v3h3l8.385 -8.415z" />',
    tablerStroke: 1.75,
  },
  ruler: {
    tabler:
      '<path d="M5 4h14a1 1 0 0 1 1 1v5a1 1 0 0 1 -1 1h-7a1 1 0 0 0 -1 1v7a1 1 0 0 1 -1 1h-5a1 1 0 0 1 -1 -1v-14a1 1 0 0 1 1 -1" /><path d="M4 8l2 0" /><path d="M4 12l3 0" /><path d="M4 16l2 0" /><path d="M8 4l0 2" /><path d="M12 4l0 3" /><path d="M16 4l0 2" />',
    tablerStroke: 1.75,
  },
  save: {
    tabler:
      '<path d="M6 4h10l4 4v10a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2v-12a2 2 0 0 1 2 -2"/><path d="M12 14m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"/><path d="M14 4l0 4l-6 0l0 -4"/>',
    tablerStroke: 2,
  },
  export: {
    tabler:
      '<path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2v-2"/><path d="M7 11l5 5l5 -5"/><path d="M12 4l0 12"/>',
    tablerStroke: 1.75,
  },
  check: {
    tabler: '<path d="M5 12l5 5l10 -10"/>',
    tablerStroke: 2.5,
  },
  flipH: {
    tabler:
      '<path d="M7 16l-4 -4l4 -4"/><path d="M17 8l4 4l-4 4"/><path d="M3 12h18"/>',
    tablerStroke: 1.8,
  },
  flipV: {
    tabler:
      '<path d="M8 7l4 -4l4 4"/><path d="M16 17l-4 4l-4 -4"/><path d="M12 3v18"/>',
    tablerStroke: 1.8,
  },
  rotateCcw: {
    tabler:
      '<path d="M5 9v-4m0 4h4"/><path d="M5 9a8 8 0 1 1 -1 5.5"/>',
    tablerStroke: 1.8,
  },
  rotateCw: {
    tabler:
      '<path d="M19 9v-4m0 4h-4"/><path d="M19 9a8 8 0 1 0 1 5.5"/>',
    tablerStroke: 1.8,
  },
  dockCollapse: {
    tabler:
      '<path d="M4 4m0 2a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2z"/><path d="M15 4v16"/><path d="M9 10l2 2l-2 2"/>',
  },
  dockExpand: {
    tabler:
      '<path d="M4 4m0 2a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2z"/><path d="M15 4v16"/><path d="M11 10l-2 2l2 2"/>',
  },
  swapColors: {
    tabler: '<path d="M7 10h14l-4 -4" /><path d="M17 14h-14l4 4" />',
  },
  copy: {
    tabler:
      '<path d="M7 7m0 2.667a2.667 2.667 0 0 1 2.667 -2.667h8.666a2.667 2.667 0 0 1 2.667 2.667v8.666a2.667 2.667 0 0 1 -2.667 2.667h-8.666a2.667 2.667 0 0 1 -2.667 -2.667z" /><path d="M4.012 16.737a2.005 2.005 0 0 1 -1.012 -1.737v-10c0 -1.1 .9 -2 2 -2h10c.75 0 1.158 .385 1.5 1" />',
  },
  paste: {
    tabler:
      '<path d="M9 5h-2a2 2 0 0 0 -2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2 -2v-12a2 2 0 0 0 -2 -2h-2" /><path d="M9 3m0 2a2 2 0 0 1 2 -2h2a2 2 0 0 1 2 2v0a2 2 0 0 1 -2 2h-2a2 2 0 0 1 -2 -2z" />',
  },
  symmetryPanel: {
    tabler:
      '<path d="M7 21l4 -12m2 0l1.48 4.439m.949 2.847l1.571 4.714" /><path d="M10 7a2 2 0 1 0 4 0a2 2 0 1 0 -4 0" /><path d="M4 12c1.526 2.955 4.588 5 8 5c3.41 0 6.473 -2.048 8 -5" /><path d="M12 5v-2" />',
  },
  fxPanel: {
    tabler:
      '<text x="11.5" y="17" text-anchor="middle" font-family="inherit" font-size="16" font-weight="700" font-style="italic" letter-spacing="0.03em">fx</text>',
    tablerFillOnly: true,
  },
  coffee: {
    tabler:
      '<path d="M3 14c.83 .642 2.077 1.017 3.5 1c1.423 .017 2.67 -.358 3.5 -1c.83 -.642 2.077 -1.017 3.5 -1c1.423 -.017 2.67 .358 3.5 1" /><path d="M8 3a2.4 2.4 0 0 0 -1 2a2.4 2.4 0 0 0 1 2" /><path d="M12 3a2.4 2.4 0 0 0 -1 2a2.4 2.4 0 0 0 1 2" /><path d="M3 10h14v5a6 6 0 0 1 -6 6h-2a6 6 0 0 1 -6 -6v-5z" /><path d="M16.746 16.726a3 3 0 1 0 .252 -5.555" />',
    tablerStroke: 1.75,
  },
  previewWindow: {
    tabler:
      '<path d="M11 19h-6a2 2 0 0 1 -2 -2v-10a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v4" /><path d="M14 14m0 1a1 1 0 0 1 1 -1h5a1 1 0 0 1 1 1v3a1 1 0 0 1 -1 1h-5a1 1 0 0 1 -1 -1z" />',
    tablerStroke: 1.75,
  },
  centerView: {
    tabler:
      '<path d="M4 8v-2a2 2 0 0 1 2 -2h2" /><path d="M4 16v2a2 2 0 0 0 2 2h2" /><path d="M16 4h2a2 2 0 0 1 2 2v2" /><path d="M16 20h2a2 2 0 0 0 2 -2v-2" /><path d="M11 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0" />',
    tablerStroke: 1.75,
  },
  fileImport: {
    tabler:
      '<path d="M14 3v4a1 1 0 0 0 1 1h4" /><path d="M5 13v-8a2 2 0 0 1 2 -2h7l5 5v11a2 2 0 0 1 -2 2h-5.5m-9.5 -2h7m-3 -3l3 3l-3 3" />',
    tablerStroke: 1.75,
  },
  gridSlice: {
    tabler:
      '<path d="M3 5a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2z" /><path d="M3 10h18" /><path d="M3 15h18" /><path d="M10 3v18" /><path d="M15 3v18" />',
    tablerStroke: 1.75,
  },
  close: {
    tabler: '<path d="M18 6l-12 12" /><path d="M6 6l12 12" />',
    tablerStroke: 2,
  },
  search: {
    tabler:
      '<path d="M10 10m-7 0a7 7 0 1 0 14 0a7 7 0 1 0 -14 0" /><path d="M21 21l-6 -6" />',
    tablerStroke: 1.75,
  },
  filter: {
    tabler:
      '<path d="M4 4h16v2.172a2 2 0 0 1 -.586 1.414l-4.414 4.414v7l-6 2v-8.5l-4.48 -4.928a2 2 0 0 1 -.52 -1.345v-2.227z" />',
    tablerStroke: 1.75,
  },
  arrowUp: {
    tabler: '<path d="M12 5l0 14" /><path d="M18 11l-6 -6" /><path d="M6 11l6 -6" />',
    tablerStroke: 2,
  },
  arrowDown: {
    tabler: '<path d="M12 5l0 14" /><path d="M18 13l-6 6" /><path d="M6 13l6 6" />',
    tablerStroke: 2,
  },
  refresh: {
    tabler:
      '<path d="M20 11a8.1 8.1 0 0 0 -15.5 -2m-.5 -4v4h4" /><path d="M4 13a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4" />',
    tablerStroke: 1.8,
  },
  settings: {
    tabler:
      '<path d="M10.325 4.317c.426 -1.756 2.924 -1.756 3.35 0a1.724 1.724 0 0 0 2.573 1.066c1.543 -.94 3.31 .826 2.37 2.37a1.724 1.724 0 0 0 1.065 2.572c1.756 .426 1.756 2.924 0 3.35a1.724 1.724 0 0 0 -1.066 2.573c.94 1.543 -.826 3.31 -2.37 2.37a1.724 1.724 0 0 0 -2.572 1.065c-.426 1.756 -2.924 1.756 -3.35 0a1.724 1.724 0 0 0 -2.573 -1.066c-1.543 .94 -3.31 -.826 -2.37 -2.37a1.724 1.724 0 0 0 -1.065 -2.572c-1.756 -.426 -1.756 -2.924 0 -3.35a1.724 1.724 0 0 0 1.066 -2.573c-.94 -1.543 .826 -3.31 2.37 -2.37c1 .608 2.296 .07 2.572 -1.065z" /><path d="M9 12a3 3 0 1 0 6 0a3 3 0 0 0 -6 0" />',
    tablerStroke: 1.75,
  },
  terminal: {
    tabler: '<path d="M5 7l5 5l-5 5" /><path d="M12 19l7 0" />',
    tablerStroke: 1.75,
  },
  winMinimize: {
    tabler: '<path d="M5 12l14 0" />',
    tablerStroke: 1.75,
  },
  winMaximize: {
    tabler:
      '<path d="M4 6a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2z" />',
    tablerStroke: 1.75,
  },
  winRestore: {
    tabler:
      '<path d="M8 8m0 2a2 2 0 0 1 2 -2h8a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-8a2 2 0 0 1 -2 -2z" /><path d="M16 8v-2a2 2 0 0 0 -2 -2h-8a2 2 0 0 0 -2 2v8a2 2 0 0 0 2 2h2" />',
    tablerStroke: 1.75,
  },
  gallery: {
    tabler:
      '<path d="M15 8h.01" /><path d="M3 6a3 3 0 0 1 3 -3h12a3 3 0 0 1 3 3v12a3 3 0 0 1 -3 3h-12a3 3 0 0 1 -3 -3v-12" /><path d="M3 16l5 -5c.928 -.893 2.072 -.893 3 0l5 5" /><path d="M14 14l1 -1c.928 -.893 2.072 -.893 3 0l3 3" />',
    tablerStroke: 2,
  },
} satisfies Record<string, IconEntry>;

export type IconId = keyof typeof ICON_DEFS;

/**
 * Returns the raw Tabler 24x24 SVG inner path markup for an icon ID.
 */
export function getIconPaths(id: IconId): string {
  return (ICON_DEFS[id] as IconEntry).tabler;
}

/**
 * Returns a complete Tabler 24x24 SVG string for the given icon ID.
 */
export function getIconSvg(
  id: IconId,
  options?: { size?: number; strokeWidth?: number }
): string {
  const entry = ICON_DEFS[id] as IconEntry;
  const sizeAttr =
    options?.size !== undefined
      ? ` width="${options.size}" height="${options.size}"`
      : "";

  if (entry.tablerFillOnly) {
    return `<svg xmlns="http://www.w3.org/2000/svg"${sizeAttr} viewBox="0 0 24 24" fill="currentColor">${entry.tabler}</svg>`;
  }
  const sw = options?.strokeWidth ?? entry.tablerStroke;
  const swAttr = sw !== undefined ? ` stroke-width="${sw}"` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg"${sizeAttr} viewBox="0 0 24 24" fill="none" stroke="currentColor"${swAttr} stroke-linecap="round" stroke-linejoin="round">${entry.tabler}</svg>`;
}

/**
 * Mounts the Tabler SVG icon for `id` into `el`.
 */
export function setIcon(
  el: HTMLElement,
  id: IconId,
  options?: { size?: number; strokeWidth?: number }
): void {
  el.innerHTML = getIconSvg(id, options);
}
