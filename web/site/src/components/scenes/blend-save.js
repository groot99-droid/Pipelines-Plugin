// The button that saves a scene's Blender file (BlendFile.astro). The addresses are read from the links on the page.
// Two ways: straight to the file the visitor chose, where the browser can do that; else collected here and handed over.
import { Collector, JoinError, LIMIT, joinPieces, sizeText } from './blend-join.js';

/** @param {unknown} e @param {number} pieces @param {number} total */
function explain(e, pieces, total) {
  const code = e instanceof JoinError ? e.code : '';
  const { piece = 0, status = 0, got = 0 } = e instanceof JoinError ? e : {};
  const which = pieces > 1 ? `Piece ${piece} of ${pieces}` : 'The file';
  if (code === 'limited') return 'GitHub is limiting downloads right now. Try again in a few minutes.';
  if (code === 'refused') return `${which} could not be fetched: GitHub answered ${status}. Try again later.`;
  if (code === 'network') return `${which} did not arrive in full. The connection failed, or GitHub refused it. Try again in a few minutes.`;
  if (code === 'short') return `The file is incomplete: ${got} of ${total} bytes arrived. Try again later.`;
  if (code === 'long') return `${which} is bigger than this page says it should be, so the file cannot be trusted.`;
  if (code === 'sum') return 'The size is right, but the sha256 does not match, so the file cannot be trusted. Try again later.';
  return 'The file could not be written. Check that there is room on the disk and that the folder may be written to.';
}

/** @param {HTMLElement} box */
export function start(box) {
  const find = (/** @type {string} */ s) => /** @type {any} */ (box.querySelector(s));
  const save = find('[data-save]'), cancel = find('[data-cancel]'), bar = find('[data-bar]'), say = find('[data-say]');
  const progress = find('progress'), count = find('[data-count]'), copy = find('[data-copy]');
  const name = box.dataset.name ?? 'scene.blend';
  const sha256 = box.dataset.sha ?? '';
  const sizes = (box.dataset.sizes ?? '').split(' ').map(Number);
  const urls = [...box.querySelectorAll('a[data-piece]')].map((a) => /** @type {HTMLAnchorElement} */ (a).href);
  const total = sizes.reduce((n, x) => n + x, 0);
  const small = total <= LIMIT;
  /** @type {AbortController | null} */
  let run = null;
  let busy = false;

  const tell = (/** @type {string} */ text, bad = false) => {
    say.classList.toggle('sc-blend__say--bad', bad);
    if (say.textContent !== text) say.textContent = text;
  };
  const leaving = (/** @type {Event} */ e) => e.preventDefault();

  // Save and Cancel take each other's place. The focus goes along when it was on the one that leaves.
  function working(/** @type {boolean} */ on) {
    const [comes, goes] = on ? [cancel, save] : [save, cancel];
    const follow = document.activeElement === goes || document.activeElement === document.body;
    comes.hidden = false;
    if (follow) comes.focus({ preventScroll: true });
    goes.hidden = true;
    bar.hidden = !on;
    cancel.removeAttribute('aria-disabled');
    if (on) window.addEventListener('beforeunload', leaving);
    else window.removeEventListener('beforeunload', leaving);
  }

  // The numbers follow the bytes. The spoken line changes only with a new piece or another quarter.
  let drawn = 0;
  function show(/** @type {number} */ got, /** @type {number} */ piece) {
    const now = performance.now();
    if (got && got < total && now - drawn < 100) return;
    drawn = now;
    const share = Math.floor((got / total) * 100);
    progress.value = got;
    count.textContent = `${sizeText(got)} of ${sizeText(total)}, ${share}%`;
    const quarter = Math.floor(share / 25) * 25;
    tell(`Downloading${urls.length > 1 ? ` piece ${piece} of ${urls.length}` : ''}.${quarter ? ` ${quarter}% done.` : ''}`);
  }

  /** @param {(chunk: Uint8Array) => unknown} write */
  const join = (write) => {
    run = new AbortController();
    drawn = 0;
    show(0, 1);
    working(true);
    return joinPieces({ urls, sizes, write, signal: run.signal, onProgress: show, sha256: small ? sha256 : '' });
  };
  // From here the file is whole, and it is too late to stop.
  const finishing = () => { cancel.setAttribute('aria-disabled', 'true'); tell('All bytes are here. Finishing the file.'); };
  const checked = small ? 'Checked: the file matches its sha256.' : 'Not checked here: the file is over 300 MB. The command to check it is below.';

  /** @param {any} handle */
  async function toDisk(handle) {
    // A file that was there before and had something in it is never removed.
    const fresh = await handle.getFile().then((/** @type {File} */ f) => f.size === 0, () => false);
    let file = null;
    try {
      file = await handle.createWritable();
      await join((chunk) => file.write(chunk));
      finishing();
      await file.close();
    } catch (e) {
      await file?.abort().catch(() => {});
      if (fresh) await handle.remove?.().catch(() => {});
      throw e;
    }
    tell(`Saved as ${handle.name}. The size is right. ${checked}`);
  }

  async function throughBrowser() {
    const parts = new Collector();
    await join((chunk) => parts.add(chunk));
    finishing();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(parts.done());
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    tell(`Handed to your browser to save as ${name}. The size is right. ${checked}`);
  }

  function byHand() {
    save.hidden = true;
    const line = find('[data-toobig]'), pieces = find('details');
    line.hidden = false;
    pieces.open = true;
    pieces.querySelector('summary').focus();
  }

  save.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    run = null; // an earlier run that was cancelled says nothing about this one
    tell('');
    try {
      let handle = null;
      const pick = /** @type {any} */ (window).showSaveFilePicker;
      if (pick) {
        try {
          handle = await pick.call(window, { suggestedName: name, types: [{ description: 'Blender file', accept: { 'application/x-blender': ['.blend'] } }] });
        } catch (e) {
          if (/** @type {any} */ (e)?.name === 'AbortError') { tell('No place was chosen, so nothing was downloaded.'); return; }
          // The dialog is not allowed here: go on as in a browser that has none.
        }
      }
      if (handle) await toDisk(handle);
      else if (small) await throughBrowser();
      else byHand();
    } catch (e) {
      if (run?.signal.aborted) tell('Cancelled. The file was not saved.');
      else tell(`${explain(e, urls.length, total)} The file was not saved.`, true);
    } finally {
      if (!cancel.hidden) working(false);
      busy = false;
    }
  });
  cancel.addEventListener('click', () => {
    if (cancel.getAttribute('aria-disabled') !== 'true') run?.abort();
  });
  save.disabled = false;

  copy.addEventListener('click', async () => {
    const said = find('[data-copied]');
    try { await navigator.clipboard.writeText(sha256); said.textContent = 'Copied'; }
    catch {
      // No clipboard here: select the text, so one key press copies it.
      getSelection()?.selectAllChildren(find('[data-sum]'));
      said.textContent = 'Selected. Copy it with the keyboard.';
    }
    copy.textContent = said.textContent === 'Copied' ? 'Copied' : 'Selected';
    setTimeout(() => { copy.textContent = 'Copy'; said.textContent = ''; }, 2500);
  });
}
