// Smooth scroll from the hero button to the dates section.
// Without JS (or with reduced motion) the plain anchor "#dates" still works.
(() => {
  const button = document.getElementById('dates-button');
  const dates = document.getElementById('dates');
  if (!button || !dates) return;

  button.addEventListener('click', (event) => {
    // Let modified clicks (new tab, etc.) behave like a normal link.
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion) return;

    event.preventDefault();
    dates.scrollIntoView({ behavior: 'smooth', block: 'start' });
    try {
      history.pushState(null, '', '#dates');
    } catch (error) {
      // Some file:// or sandboxed contexts refuse history updates; scrolling still works.
    }
    dates.focus({ preventScroll: true });
  });
})();
