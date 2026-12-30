// Small constants and tests that every part of the engine reads. Imports nothing from the engine.
// Moved verbatim from commit.mjs.

// Safe to push: a commit that, pushed without another one, would leave the code broken. It uses a
// name only the other commit brings in, imports a file only the other commit adds, or takes out
// something the other commit still has to stop using. Read from the diff alone, no model.
const CODE_FILE = /\.(m?js|cjs|jsx?|tsx?|py|rb|go|rs|php|java|kt|swift|vue|svelte|html?|liquid)$/i;
const DOM_API = /^(exec|execFile|execSync|execFileSync|spawn|spawnSync|fork|readFile|writeFile|readFileSync|writeFileSync|readdir|readdirSync|mkdir|mkdirSync|existsSync|statSync|promisify|createServer|fetch|structuredClone|AbortController|URLSearchParams|TextDecoder|TextEncoder|documentElement|querySelector(All)?|(add|remove)EventListener|classList|innerHTML|outerHTML|textContent|innerText|getBoundingClientRect|requestAnimationFrame|cancelAnimationFrame|set(Timeout|Interval)|clear(Timeout|Interval)|localStorage|sessionStorage|dataset|scroll(Top|Left|IntoView|Height|Width)|offset(Width|Height|Top|Left)|client(Width|Height)|matchMedia|getComputedStyle|createElement|appendChild|insertAdjacentHTML|preventDefault|stopPropagation|currentTarget|getAttribute|setAttribute|removeAttribute|toggleAttribute|closest|contains|setProperty|getPropertyValue|isEqualNode|isSameNode|isConnected|(first|last)ElementChild|(next|previous)ElementSibling|(first|last)Child|(next|previous)Sibling|parent(Element|Node)|childNodes|childElementCount|replace(With|Children|Child)|insertBefore|insertAdjacent(Element|Text)|removeChild|elementFromPoint|elementsFromPoint|activeElement|hasAttribute|getAnimations|transformOrigin|pointerEvents|offsetParent|nodeType|nodeName|tagName|className|createDocumentFragment|createTextNode|createRange|createContextualFragment|MutationObserver|ResizeObserver|IntersectionObserver|setPointerCapture|releasePointerCapture)$/;
const STOPWORDS = new Set(('the and for with from that this are was were not but you your our its into out over then than when what which while also just only more most some any each all can will would should could has have had been being does did done use used uses using via per new old get set let var const function return import export default async await class extends true false null undefined typeof instanceof try catch finally throw case switch break continue else void yield static public private string number object array value values item items list data file files path name names text type types error errors event events options option result results index length push map filter find join split slice replace trim keys entries json html css div span button input src href class style width height left right top bottom px rem var auto none block flex grid ').split(/\s+/));

// Subjects a group's own shape decides, before any guessing from names: a pile of rebuilt binaries,
// images nothing points at any more, a README, the same front-matter edit across posts, something
// moved from one place to another, a part taken out.
const ARCHIVE = /^(zip|tar|gz|tgz|bz2|xz|7z|rar|dmg|pkg|exe|msi|deb|rpm|apk|ipa|jar|whl|crx|xpi|appimage)$/;
const TAG_KEYS = /^(tags?|categor(y|ies)|labels?|topics?)$/i;
function partKind(p) {
  return /(^|\/)_?pages?\/[^/]+\.(html?|md|markdown)$/i.test(p) || /^[^/]+\.html?$/i.test(p) ? 'page'
    : /(^|\/)_layouts\//.test(p) ? 'layout' : /(^|\/)_?(includes|partials|components)\//.test(p) ? 'section' : '';
}
// Lock files and Go's module files are written by the tool: their chunks and checksums say nothing
// about a feature, so they are never split and never matched on wording.
const LOCK_FILE = /(^|\/)(go\.(sum|mod|work\.sum)|[^/]+\.lock|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|bun\.lockb?)$/i;

// New tests and tool configs that came along with a bigger change (most of the lines are elsewhere)
// support it; they are not what the commit is about.
const isTestPath = (p) => /(^|\/)(tests?|spec|__tests__)\/|[._-](test|spec)\.[cm]?[jt]sx?$|(^|\/)test[-_][\w-]+\.[cm]?[jt]s$|(^|\/)test_[\w]+\.py$/i.test(p);

export { STOPWORDS, DOM_API, LOCK_FILE, isTestPath, CODE_FILE, ARCHIVE, TAG_KEYS, partKind };
