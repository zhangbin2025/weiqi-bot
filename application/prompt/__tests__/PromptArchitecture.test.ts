import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(file);
    return file.endsWith('.ts') ? [file] : [];
  });
}

function propertyName(node: ts.PropertyName | undefined): string | undefined {
  if (!node) return undefined;
  if (ts.isIdentifier(node) || ts.isStringLiteral(node)) return node.text;
  return undefined;
}

describe('Prompt architecture', () => {
  it('业务源码不得硬编码模型可见的系统消息或工具说明', () => {
    const roots = [resolve(process.cwd(), 'application'), resolve(process.cwd(), 'infrastructure/mcp')];
    const violations: string[] = [];
    for (const root of roots) for (const file of sourceFiles(root)) {
      if (file.endsWith('/ChatRole.ts')) continue; // 角色说明仅用于宿主 UI，不发送给模型
      const source = readFileSync(file, 'utf8');
      const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
      const lineOf = (node: ts.Node): number => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      const isLiteral = (node: ts.Expression): boolean =>
        (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && node.text.trim().length > 0;
      const visit = (node: ts.Node): void => {
        if (ts.isPropertyAssignment(node) && propertyName(node.name) === 'description' && isLiteral(node.initializer)) {
          violations.push(`${relative(root, file)}:${lineOf(node)} 固定 description 应改为 Prompt ID`);
        }
        if (ts.isPropertyAssignment(node)
          && ['systemPrompt', 'systemSuffix', 'developerPrompt'].includes(propertyName(node.name) ?? '')
          && isLiteral(node.initializer)) {
          violations.push(`${relative(root, file)}:${lineOf(node)} 固定系统提示词应改为 Prompt ID`);
        }
        if (ts.isObjectLiteralExpression(node)) {
          const role = node.properties.find((p): p is ts.PropertyAssignment =>
            ts.isPropertyAssignment(p) && propertyName(p.name) === 'role');
          const content = node.properties.find((p): p is ts.PropertyAssignment =>
            ts.isPropertyAssignment(p) && propertyName(p.name) === 'content');
          if (role && content && isLiteral(role.initializer)
            && ['system', 'developer'].includes(role.initializer.text) && isLiteral(content.initializer)) {
            violations.push(`${relative(root, file)}:${lineOf(content)} 固定 system/developer 消息应改为 Prompt ID`);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
    expect(violations).toEqual([]);
  });
});
