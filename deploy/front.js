// A relay message begins with a byte under 4, a website request with a letter. See front.conf.
// The website's way depends on the kind of address, because Caddy takes no IPv6 visitor at an IPv4 address.
let to;
function look(s) {
  s.on('upload', data => {
    if (!data.length) return;
    to = data.charCodeAt(0) < 4 ? '127.0.0.1:8442' : s.remoteAddress.includes(':') ? '[::1]:8443' : '127.0.0.1:8443';
    s.done();
  });
}
export default { look, to: () => to };
