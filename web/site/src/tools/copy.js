// The copy buttons beside the commands of a tool page. One line of the page says out loud what happened.

/** Shows the buttons and wires them. `status` is an element with role="status". */
export function wireCopy(root, status, clipboard = navigator.clipboard) {
  for (const button of root.querySelectorAll('[data-copy]')) {
    const code = button.parentElement.querySelector('code');
    let back = 0;
    button.hidden = false;
    button.addEventListener('click', async () => {
      clearTimeout(back);
      try {
        await clipboard.writeText(code.textContent);
        button.textContent = 'Copied';
        status.textContent = 'Copied';
      } catch {
        // No clipboard here: select the command, so one key press copies it.
        getSelection().selectAllChildren(code);
        button.textContent = 'Selected';
        status.textContent = 'Not copied. The command is selected: copy it from there.';
      }
      back = setTimeout(() => { button.textContent = 'Copy'; status.textContent = ''; }, 2500);
    });
  }
}
