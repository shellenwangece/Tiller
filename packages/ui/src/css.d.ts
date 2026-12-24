declare module '*.css';
declare module '*?inline' {
  const text: string;
  export default text;
}
declare module '*?raw' {
  const text: string;
  export default text;
}
declare module 'virtual:tiller-phone-app' {
  const script: string;
  export default script;
}
