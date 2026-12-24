// The Tiller mark, inside the page itself.
import svg from './tiller.svg?raw';

const MARK = `data:image/svg+xml,${encodeURIComponent(svg).replaceAll('(', '%28').replaceAll(')', '%29')}`;
export const Mark = () => <img src={MARK} width="28" height="28" alt="" />;
