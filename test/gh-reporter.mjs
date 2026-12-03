// Reportero de node:test para GitHub Actions: cada prueba que falla sale como un aviso (::error) con su
// nombre, archivo y mensaje. Los avisos se ven en la página del commit sin tener que abrir el registro.
// Se usa en .github/workflows/ci.yml además del reportero normal (spec).
const clean = (s) =>
  String(s || '')
    .replace(/%/g, '%25')
    .replace(/\r/g, '')
    .replace(/\n/g, '%0A');

export default async function* reporter(source) {
  for await (const ev of source) {
    if (ev.type !== 'test:fail') continue;
    const d = ev.data;
    // sólo las pruebas, no los archivos enteros
    if (d.details?.type === 'suite' || !d.name || d.nesting > 0) continue;
    const err = d.details?.error;
    const cause = err?.cause || err;
    const msg = cause?.message || String(cause || 'falló');
    const file = d.file ? d.file.replace(/^.*?(test[\\/])/, '$1').replace(/\\/g, '/') : '';
    yield `::error file=${clean(file)},line=${d.line || 1},title=${clean(d.name)}::${clean(msg.slice(0, 900))}\n`;
  }
}
