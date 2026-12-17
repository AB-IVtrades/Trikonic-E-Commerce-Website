// Vercel Web Analytics for the static storefront.
(() => {
  window.va = window.va || function () {
    (window.vaq = window.vaq || []).push(arguments);
  };
  const source = '/_vercel/insights/script.js';
  if (document.querySelector(`script[src="${source}"]`)) return;
  const script = document.createElement('script');
  script.defer = true;
  script.src = source;
  document.head.appendChild(script);
})();
