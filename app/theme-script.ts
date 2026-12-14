/**
 * Runs before paint to apply the saved/system theme without a flash.
 * Shared with proxy.ts, which allows exactly this script in the portfolio's
 * Content-Security-Policy by its SHA-256 hash — edit it here only.
 */
export const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem('theme');if(!t){t=window.matchMedia('(prefers-color-scheme:light)').matches?'light':'dark'}document.documentElement.setAttribute('data-theme',t)}catch(e){document.documentElement.setAttribute('data-theme','dark')}})()`;
