// The plain driver: two stacked pictures and a crossfade. No canvas. "melt" falls back to it.
// The pictures are see-through, so one goes as the other comes, and the two are added up ("plus-lighter"): what
// both have stays solid, and what neither has stays empty. A browser without that mode dips a little half way.
export default {
  name: 'fade',
  supported: () => true,
  create(stage) {
    let low = null;
    let high = null;
    stage.style.isolation = 'isolate';
    const style = (image, opacity, mode) => {
      image.el.style.opacity = opacity;
      image.el.style.mixBlendMode = mode;
    };
    const put = (a, b) => {
      if (a === low && b === high) return;
      for (const old of [low, high]) if (old) style(old, '', '');
      stage.replaceChildren(...(b ? [a.el, b.el] : [a.el]));
      low = a;
      high = b;
    };
    const show = (image) => {
      put(image, null);
      style(image, '', '');
    };
    return {
      show,
      setProgress(from, to, t) {
        if (from === to || t <= 0) return show(from);
        if (t >= 1) return show(to);
        put(from, to);
        style(from, 1 - t, '');
        style(to, t, 'plus-lighter');
      },
      destroy() {
        for (const image of [low, high]) if (image) style(image, '', '');
        stage.replaceChildren();
      },
    };
  },
};
