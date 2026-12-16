/**
 * A buzz in the hand. Android has navigator.vibrate. iPhones do not: there the only thing a web page can do is
 * toggle a native switch control, which the system answers with a light tap (Safari 17.4+). Best effort on both.
 */
let label: HTMLLabelElement | null = null;

const iosTick = (): void => {
  if (!label) {
    label = document.createElement('label');
    label.style.cssText = 'position:fixed;left:-99px;top:-99px;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('switch', '');
    label.appendChild(input);
    document.body.appendChild(label);
  }
  label.click();
};

export const haptic = (pattern: number | number[] = 12): void => {
  try {
    if (typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
      return;
    }
    const n = Array.isArray(pattern) ? Math.ceil(pattern.length / 2) : 1;
    for (let i = 0; i < n; i++) setTimeout(iosTick, i * 70);
  } catch {
    /* no haptics here */
  }
};
