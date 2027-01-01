// Patches drawn HTML into the page in place. The cards and the cart both redraw through it.

// Redraws that would change nothing leave the page alone, so animations in flight keep going.
// A redraw that does change something patches the page in place (patch, below) instead of replacing
// it: what stayed the same stays the same element. So the caret and focus stay where you are typing,
// an open diff keeps its scroll, hover states don't blink off and on under the pointer, and tick,
// entrance and FLIP animations that are running carry on instead of starting over.
// A node is the same one when its tag, its data-k (or, without one, its first class) match.
// data-re on a new node asks for a fresh element (to replay an entrance); el.__gone marks an element
// that an exit animation has already folded away, which is never used again.
const keyOf = (n) => (n.nodeType === 1 ? n.getAttribute('data-k') : null);
const sameNode = (o, n) => o.nodeType === n.nodeType && o.nodeName === n.nodeName
  && (o.nodeType !== 1 || (!o.__gone && !n.hasAttribute('data-re') && keyOf(o) === keyOf(n) && (o.classList[0] || '') === (n.classList[0] || '')));
function patchNode(o, n) {
  if (o.nodeType !== 1) { if (o.nodeValue !== n.nodeValue) o.nodeValue = n.nodeValue; return; }
  const html = o.namespaceURI === 'http://www.w3.org/1999/xhtml';
  // icons and diff bodies are big and rarely change: one native compare instead of walking them
  if ((!html || o.classList.contains('cm-dv')) && o.isEqualNode(n)) return;
  // inline styles belong to whoever set them (a running fold, the banner's clock) unless the markup has its own
  for (const a of n.attributes) if (o.getAttribute(a.name) !== a.value) o.setAttribute(a.name, a.value);
  for (let i = o.attributes.length - 1; i >= 0; i--) { const name = o.attributes[i].name; if (name !== 'style' && !n.hasAttribute(name)) o.removeAttribute(name); }
  if (html && (o.nodeName === 'INPUT' || o.nodeName === 'TEXTAREA')) {
    if (o.type === 'checkbox' || o.type === 'radio') { const on = n.hasAttribute('checked'); if (o.checked !== on) o.checked = on; }
    else if (o.value !== n.value) {
      // what you typed is already what the markup says, so this only runs when the message itself changed (Reset, a new style)
      const at = o === document.activeElement ? [o.selectionStart, o.selectionEnd, o.selectionDirection] : null;
      o.value = n.value;
      if (at) try { o.setSelectionRange(...at); } catch {}
    }
    return;
  }
  patchKids(o, n);
}
function patchKids(from, to) {
  let o = from.firstChild, olds = null, news = null;
  for (let n = to.firstChild, next; n; n = next) {
    next = n.nextSibling;
    const k = keyOf(n);
    let hit = null;
    if (k != null) {
      if (!olds) { olds = new Map(); for (let c = o; c; c = c.nextSibling) { const ck = keyOf(c); if (ck != null && !c.__gone && !olds.has(ck)) olds.set(ck, c); } }
      hit = olds.get(k) || null;
      if (hit && (hit.parentNode !== from || !sameNode(hit, n))) hit = null;
      if (hit) olds.delete(k);
    } else if (n.nodeType !== 1) {
      if (o && o.nodeType === n.nodeType) hit = o; // text only pairs with the text right here: looking ahead for it would throw away the elements in between
    } else {
      for (let c = o; c; c = c.nextSibling) if (keyOf(c) == null && sameNode(c, n)) { hit = c; break; }
    }
    if (!hit) { from.insertBefore(n, o); continue; }
    // Whatever sits before it and isn't coming back goes now, so the one we keep doesn't have to move
    // (a move would restart its animations and drop focus inside it).
    while (o && o !== hit) {
      const ok = keyOf(o);
      if (ok != null && !o.__gone) {
        if (!news) { news = new Set(); for (let c = n; c; c = c.nextSibling) { const ck = keyOf(c); if (ck != null) news.add(ck); } }
        if (news.has(ok) && (!olds || olds.get(ok) === o)) break; // still wanted further down
      }
      const dead = o; o = o.nextSibling; dead.remove();
    }
    if (o === hit) o = o.nextSibling; else from.insertBefore(hit, o);
    patchNode(hit, n);
  }
  while (o) { const dead = o; o = o.nextSibling; dead.remove(); }
}
export function patch(root, html) {
  const t = document.createElement('template'); t.innerHTML = html;
  const act = document.activeElement, own = act && act !== document.body && root.contains(act);
  const sel = own && act.selectionStart != null ? [act.selectionStart, act.selectionEnd, act.selectionDirection] : null;
  patchKids(root, t.content);
  // a card that changed places took its focused field with it: hand the focus back
  if (own && act.isConnected && document.activeElement !== act) { act.focus({ preventScroll: true }); if (sel) try { act.setSelectionRange(...sel); } catch {} }
}
