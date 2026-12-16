import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as ts from 'typescript';

const SRC_ROOT = resolve(__dirname, '../src');

const REACT_HOOKS = new Set([
  'useState',
  'useEffect',
  'useCallback',
  'useMemo',
  'useRef',
  'useContext',
  'useReducer',
  'useLayoutEffect',
  'useIsFocused',
  'useFocusEffect',
  'useNavigation',
  'useRoute',
  'useSafeAreaInsets',
  'useWindowDimensions',
]);

const COMPONENT_WRAPPERS = new Set(['memo', 'forwardRef']);

function isComponentWrapperCall(call: ts.CallExpression): boolean {
  if (ts.isIdentifier(call.expression)) {
    return COMPONENT_WRAPPERS.has(call.expression.text);
  }
  if (
    ts.isPropertyAccessExpression(call.expression) &&
    ts.isIdentifier(call.expression.expression) &&
    call.expression.expression.text === 'React'
  ) {
    return COMPONENT_WRAPPERS.has(call.expression.name.text);
  }
  return false;
}

function walkSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('React hook call rules', () => {
  it('never calls React hooks inside nested callbacks, conditionals, loops, or nested components', () => {
    const violations: string[] = [];

    for (const file of walkSourceFiles(SRC_ROOT)) {
      const text = readFileSync(file, 'utf8');
      const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

      const visit = (
        node: ts.Node,
        frames: Array<{ kind: 'fn' | 'cond'; label: string }>,
      ) => {
        let nextFrames = frames;

        if (ts.isFunctionLike(node)) {
          const parent = node.parent;
          const wrappedComponent =
            ts.isCallExpression(parent) && isComponentWrapperCall(parent);
          const isAnonymousCallback =
            !wrappedComponent &&
            (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
            (ts.isCallExpression(parent) ||
              ts.isReturnStatement(parent) ||
              ts.isPropertyAssignment(parent) ||
              ts.isJsxExpression(parent));
          const name =
            ((ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) &&
              node.name?.text) ||
            (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)
              ? parent.name.text
              : '') ||
            (wrappedComponent &&
            ts.isVariableDeclaration(parent.parent) &&
            ts.isIdentifier(parent.parent.name)
              ? parent.parent.name.text
              : '') ||
            '<anonymous>';
          nextFrames = [
            ...frames,
            {
              kind: 'fn',
              label: isAnonymousCallback ? `callback(${name})` : name,
            },
          ];
        } else if (
          ts.isIfStatement(node) ||
          ts.isConditionalExpression(node) ||
          ts.isForStatement(node) ||
          ts.isForOfStatement(node) ||
          ts.isForInStatement(node) ||
          ts.isWhileStatement(node) ||
          ts.isDoStatement(node)
        ) {
          nextFrames = [...frames, { kind: 'cond', label: ts.SyntaxKind[node.kind] }];
        }

        if (
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          REACT_HOOKS.has(node.expression.text)
        ) {
          const fnFrames = nextFrames.filter((f) => f.kind === 'fn');
          const condFrames = nextFrames.filter((f) => f.kind === 'cond');
          const inCallback =
            fnFrames.length > 0 &&
            fnFrames[fnFrames.length - 1].label.startsWith('callback(');
          if (fnFrames.length > 1 || condFrames.length > 0 || inCallback) {
            const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
            violations.push(
              `${file.replace(`${SRC_ROOT}/`, 'src/')}:${line + 1} ${node.expression.text} inside [${nextFrames.map((f) => f.label).join(' -> ')}]`,
            );
          }
        }

        ts.forEachChild(node, (child) => visit(child, nextFrames));
      };

      visit(sf, []);
    }

    expect(violations).toEqual([]);
  });
});
