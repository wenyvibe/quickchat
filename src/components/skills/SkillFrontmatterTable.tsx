import React from 'react';
import type { SkillFrontmatterField } from '@/utils/skill-frontmatter';

/**
 * SKILL.md frontmatter 展示组件：name / description 等头部标注字段
 * 以表格形式单独展示（视觉与消息渲染管线里的 Markdown 表格一致）。
 */
const SkillFrontmatterTable: React.FC<{ fields: SkillFrontmatterField[] }> = ({ fields }) => (
  <div className="my-4 max-w-full overflow-x-auto rounded-lg border border-control-border bg-code">
    <table className="w-full text-sm text-left border-collapse">
      <thead className="bg-code-header font-semibold">
        <tr className="border-b border-border">
          <th className="w-48 px-4 py-2.5 text-text-primary">字段</th>
          <th className="px-4 py-2.5 text-text-primary">内容</th>
        </tr>
      </thead>
      <tbody>
        {fields.map(({ key, value }) => (
          <tr
            key={key}
            className="border-b border-border last:border-b-0 hover:bg-surface transition-colors"
          >
            <td className="whitespace-nowrap px-4 py-2.5 align-top font-mono text-[13px] text-text-secondary">
              {key}
            </td>
            <td className="break-words whitespace-pre-wrap px-4 py-2.5 align-top text-text-body">
              {value || <span className="text-text-muted">（空）</span>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

export default SkillFrontmatterTable;
