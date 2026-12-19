import ts from 'typescript';
import { readdir, readFile } from 'node:fs/promises';

const files = (await readdir('src', { recursive: true })).filter(file => file.endsWith('.tsx'));
for (const file of files) {
  const source = ts.createSourceFile(file, await readFile('src/' + file, 'utf8'), ts.ScriptTarget.Latest, true);
  function check(node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      if (/^[a-z]/.test(node.tagName.getText())) throw Error(file + ' uses an HTML element');
      for (const prop of node.attributes.properties) {
        if (['className', 'style', 'dangerouslySetInnerHTML'].includes(prop.name?.getText())) {
          throw Error(file + ' uses a browser-only attribute');
        }
      }
    }
    ts.forEachChild(node, check);
  }
  check(source);
}
console.log('Checked ' + files.length + ' native view modules');
