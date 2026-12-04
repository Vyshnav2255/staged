// Fluent Color emoji (Microsoft, MIT, see emoji/LICENSE) for the gitmoji set.
// Only the picture changes: messages keep real emoji text, so git and GitHub read them as usual.
// An emoji outside the set falls back to the system font.
const FILE = { '✨': 'sparkles', '🎉': 'party-popper', '🚸': 'children-crossing', '♿': 'wheelchair-symbol', '🔍': 'magnifying-glass-tilted-left', '🌐': 'globe-with-meridians', '🥚': 'egg', '💸': 'money-with-wings', '🧵': 'thread', '🦺': 'safety-vest', '📈': 'chart-increasing', '🐛': 'bug', '🚑': 'ambulance', '🩹': 'adhesive-bandage', '🔒': 'locked', '🥅': 'goal-net', '✏': 'pencil', '🚨': 'police-car-light', '⏪': 'fast-reverse-button', '💄': 'lipstick', '💫': 'dizzy', '🎨': 'artist-palette', '📱': 'mobile-phone', '🍱': 'bento-box', '🔊': 'speaker-high-volume', '🔇': 'muted-speaker', '📝': 'memo', '💬': 'speech-balloon', '📄': 'page-facing-up', '💡': 'light-bulb', '🗃': 'card-file-box', '♻': 'recycling-symbol', '⚡': 'high-voltage', '🔥': 'fire', '⚰': 'coffin', '🚚': 'delivery-truck', '🏗': 'building-construction', '🏷': 'label', '🧪': 'test-tube', '✅': 'check-mark-button', '🚧': 'construction', '🧑‍💻': 'technologist', '🔧': 'wrench', '🔨': 'hammer', '📦': 'package', '⬆': 'up-arrow', '⬇': 'down-arrow', '➕': 'plus', '➖': 'minus', '📌': 'pushpin', '👷': 'construction-worker', '💚': 'green-heart', '🚀': 'rocket', '🔖': 'bookmark', '🙈': 'see-no-evil-monkey', '🔀': 'shuffle-tracks-button', '🌱': 'seedling', '🚩': 'triangular-flag' };

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const key = (e) => String(e || '').replace(/️/g, '');
// One emoji: a keycap-free pictograph, optionally joined by ZWJ (🧑‍💻), with variation selectors.
const ONE = /\p{Extended_Pictographic}️?(?:‍\p{Extended_Pictographic}️?)*|[➕➖]/gu;

/** HTML for one emoji: the Fluent picture when we have it, else the character itself. */
export function emo(e, cls = '') {
  const f = FILE[key(e)];
  if (!f) return esc(e);
  return `<img class="fe${cls ? ' ' + cls : ''}" src="emoji/${f}.svg" alt="${esc(e)}" draggable="false">`;
}

/** Swap emoji inside already escaped HTML text (a commit subject, a plan line). */
export const emojify = (html) => String(html ?? '').replace(ONE, (m) => (FILE[key(m)] ? emo(m) : m));

/** True when the emoji has a Fluent picture. */
export const hasFluent = (e) => !!FILE[key(e)];

// Warm the cache for the common ones so the first card doesn't pop in.
for (const e of ['✨', '🐛', '💄', '♻', '📝', '🔧', '⚡', '🔥', '🚀', '✅']) { const i = new Image(); i.src = `emoji/${FILE[e]}.svg`; }
