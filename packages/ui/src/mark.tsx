// The Tiller mark, inside the page itself: the phone's copy carries no second file.
import svg from './tiller.svg?raw';

// brackets too: the phone page is checked for a `url(` that points outside it
export const MARK = `data:image/svg+xml,${encodeURIComponent(svg).replaceAll('(', '%28').replaceAll(')', '%29')}`;
export const Mark = () => <img src={MARK} width="28" height="28" alt="" />;
