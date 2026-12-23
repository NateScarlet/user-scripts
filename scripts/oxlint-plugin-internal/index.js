/**
 * 项目内部的 oxlint 规则插件。
 *
 * 通过 `.oxlintrc.json` 的 `jsPlugins` 加载，规则以 `internal/` 为命名空间。
 */

const plugin = {
  meta: {
    name: 'internal',
  },
  rules: {
    'no-private-identifier': {
      meta: {
        type: 'suggestion',
        docs: {
          url: 'https://google.github.io/styleguide/tsguide.html#private-fields',
        },
      },
      create: (ctx) => ({
        PrivateIdentifier: (node) => {
          ctx.report({
            node,
            message: 'use Typescript visibility annotations instead',
          });
        },
      }),
    },
    'prefer-instance-function': {
      meta: {
        type: 'suggestion',
        hasSuggestions: true,
        fixable: 'code',
        docs: {
          url: "https://github.com/Microsoft/TypeScript/wiki/'this'-in-TypeScript#use-instance-functions",
        },
      },
      create: (ctx) => ({
        MethodDefinition: (node) => {
          if (node.kind !== 'method') {
            return;
          }
          if (node.accessibility && node.accessibility !== 'public') {
            return;
          }
          if (node.value.generator) {
            // generator is unlikely to be used as callback
            return;
          }
          ctx.report({
            node,
            message:
              'should use instance function if method can be used as callback',
            fix: (fixer) => [
              fixer.insertTextBefore(node.value.body, '=> '),
              fixer.replaceTextRange(
                [node.range[0], node.key.range[1]],
                `public readonly ${node.key.name} = ${
                  node.value.async ? 'async ' : ''
                }`
              ),
            ],
            suggest: [
              {
                desc: 'mark as private',
                fix: (fixer) => fixer.insertTextBefore(node.key, 'private '),
              },
              {
                desc: 'mark as protected',
                fix: (fixer) => fixer.insertTextBefore(node.key, 'protected '),
              },
            ],
          });
        },
      }),
    },
  },
};

export default plugin;
