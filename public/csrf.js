(function () {
  var tokenMeta = document.querySelector('meta[name="csrf-token"]');
  var token = tokenMeta ? tokenMeta.getAttribute('content') : '';

  if (!token) return;

  document.querySelectorAll('form').forEach(function (form) {
    if (form.querySelector('input[name="_csrf"]')) return;
    var input = document.createElement('input');
    input.type = 'hidden';
    input.name = '_csrf';
    input.value = token;
    form.appendChild(input);
  });

  if (window.fetch) {
    var originalFetch = window.fetch.bind(window);
    window.fetch = function (resource, options) {
      var nextOptions = options ? Object.assign({}, options) : {};
      nextOptions.headers = new Headers(nextOptions.headers || {});
      var method = String(nextOptions.method || 'GET').toUpperCase();

      if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
        nextOptions.headers.set('x-csrf-token', token);
      }

      return originalFetch(resource, nextOptions);
    };
  }
})();
