// Works the loading mark over a set that loads (LoadingMark.astro, kind="set"). It changes only what the wait looks
// like: the page says when to show it, and nothing waits for it.
//
//   const wait = setWait(element);
//   wait.show('Loading the live set');   wait.say('Loading the live set, 42%');
//   wait.rest();    the file is here: the logo stops and gives its WebGL context back, before the set is unpacked
//   wait.hide();    ready, or failed: the plate leaves. show() can bring it back.
const FADE = 300; // as in LoadingMark.astro
const page = document.documentElement;

export function setWait(root) {
  const logo = root.querySelector('[data-morph-logo]');
  const words = root.querySelector('[data-words]');
  let wanted = !root.hidden;
  let timer = 0;

  // Behind the cover over the whole page nobody sees it, and one melting logo is enough: it waits for that to go.
  const tell = () => { logo.dataset.run = wanted && !page.dataset.cover ? 'yes' : 'no'; };
  document.addEventListener('cover:gone', tell);
  tell();

  return {
    show(text) {
      clearTimeout(timer);
      words.textContent = text;
      delete root.dataset.leaving;
      root.hidden = false;
      wanted = true;
      tell();
    },
    say(text) { words.textContent = text; },
    rest() { wanted = false; tell(); },
    hide() {
      wanted = false;
      tell();
      if (root.hidden) return;
      root.dataset.leaving = '';
      clearTimeout(timer);
      timer = setTimeout(() => { root.hidden = true; }, FADE);
    },
  };
}
