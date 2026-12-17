/** Whether this is the public demo. It goes by the address alone, so nothing has to be switched on, or can be left on. */
export const inDemo = () => typeof window !== "undefined" && /^\/demo(\/|$)/.test(window.location.pathname);

/** Where the desk lives right now. */
export const home = () => (inDemo() ? "/demo" : "/desk");
