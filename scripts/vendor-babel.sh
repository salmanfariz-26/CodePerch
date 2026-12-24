#!/bin/sh
# Wraps @babel/parser (MIT) so it runs in a Web Worker, Node and JavaScriptCore without a module system.
# Usage: sh scripts/vendor-babel.sh <path to node_modules/@babel/parser>
set -e
src="$1"
out="$(dirname "$0")/../docs/vendor/babel-parser.js"
version=$(node -e "console.log(require('$src/package.json').version)")
{
  echo "// @babel/parser $version (MIT, see babel-parser-LICENSE.txt). Wrapped by scripts/vendor-babel.sh."
  echo "(function(){var module={exports:{}},exports=module.exports;"
  # The source map is not shipped, so drop the comment that points to it.
  grep -v "^//# sourceMappingURL=" "$src/lib/index.js"
  echo ";globalThis.babelParser=module.exports})();"
} > "$out"
cp "$src/LICENSE" "$(dirname "$0")/../docs/vendor/babel-parser-LICENSE.txt"
echo "Wrote $out ($version)"
