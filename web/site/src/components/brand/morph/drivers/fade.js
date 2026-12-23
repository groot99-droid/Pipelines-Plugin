// The default driver: two stacked pictures and an opacity crossfade. No canvas.
// The pictures are opaque, so the lower one stays solid and only the upper one fades in.
export default {
  name: 'fade',
  supported: () => true,
  create(stage) {
    let low = null;
    let high = null;
    const put = (a, b) => {
      if (a === low && b === high) return;
      stage.replaceChildren(...(b ? [a.el, b.el] : [a.el]));
      low = a;
      high = b;
    };
    const show = (image) => {
      put(image, null);
      image.el.style.opacity = '';
    };
    return {
      show,
      setProgress(from, to, t) {
        if (from === to) return show(from);
        put(from, to);
        from.el.style.opacity = '';
        to.el.style.opacity = t;
      },
      destroy() {
        for (const image of [low, high]) if (image) image.el.style.opacity = '';
        stage.replaceChildren();
      },
    };
  },
};
