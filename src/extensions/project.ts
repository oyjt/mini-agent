import { lstat, opendir } from 'node:fs/promises'
import { join } from 'node:path'
import { parseDocument } from 'yaml'
import { z } from 'zod'
import type { Workspace } from '../tools/coding/workspace.ts'
import { ToolError } from '../tools/errors.ts'
import { defineTool, type ToolRegistry } from '../tools/registry.ts'

const skillName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const skillsDirectory = '.mini-agent/skills'
const maxContextLength = 12000

export interface SkillMetadata { name: string; description: string; path: string }

async function exists(workspace: Workspace, path: string): Promise<boolean> {
  try { await lstat(await workspace.path(path)); return true }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/** SKILL.md 使用标准 YAML front matter；只解析元数据，不执行文件中的代码。 */
function parseSkill(source: string, name: string): { metadata: SkillMetadata; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source)
  if (!match || match[1]!.length > 4000) throw new Error('Skill front matter 无效：' + name)
  const document = parseDocument(match[1]!, { strict: true, uniqueKeys: true })
  if (document.errors.length || document.warnings.length) throw new Error('Skill YAML 无效：' + name)
  const metadata = z.object({
    name: z.string().max(64).regex(skillName),
    description: z.string().trim().min(1).max(500),
  }).safeParse(document.toJS({ maxAliasCount: 0 }))
  if (!metadata.success || metadata.data.name !== name) throw new Error('Skill 名称或描述无效：' + name)
  return { metadata: { ...metadata.data, path: skillsDirectory + '/' + name + '/SKILL.md' }, body: source.slice(match[0].length) }
}

export class ProjectContext {
  readonly instructions: string
  private readonly workspace: Workspace
  private readonly skills: readonly SkillMetadata[]

  private constructor(workspace: Workspace, instructions: string, skills: SkillMetadata[]) {
    this.workspace = workspace
    this.instructions = instructions
    this.skills = skills
  }

  /** 启动时只将 AGENTS.md 和 Skill 索引加入模型上下文，正文按需加载。 */
  static async load(workspace: Workspace): Promise<ProjectContext> {
    const instructions = await exists(workspace, 'AGENTS.md') ? await workspace.read('AGENTS.md') : ''
    if (instructions.length > 8000) throw new Error('AGENTS.md 超过 8000 字符，请精简后重试')
    const skills: SkillMetadata[] = []
    if (await exists(workspace, skillsDirectory)) {
      const directory = await workspace.path(skillsDirectory)
      if (!(await lstat(directory)).isDirectory()) throw new Error('Skills 路径必须是目录')
      let scanned = 0
      for await (const entry of await opendir(directory)) {
        if (++scanned > 100) throw new Error('Skills 目录条目过多（最多 100）')
        if (!entry.isDirectory() || !skillName.test(entry.name) || entry.name.length > 64) continue
        const path = join(skillsDirectory, entry.name, 'SKILL.md')
        if (!await exists(workspace, path)) continue
        const { metadata } = parseSkill(await workspace.read(path), entry.name)
        skills.push(metadata)
        if (skills.length > 30) throw new Error('Skills 数量超限（最多 30）')
      }
    }
    skills.sort((a, b) => a.name.localeCompare(b.name))
    const context = new ProjectContext(workspace, instructions, skills)
    if (context.toPrompt().length > maxContextLength) throw new Error('项目上下文超过长度限制，请减少 Skill 描述')
    return context
  }

  catalog(): SkillMetadata[] { return structuredClone([...this.skills]) }

  toPrompt(): string {
    if (!this.instructions && !this.skills.length) return ''
    return JSON.stringify({ agents: this.instructions, skills: this.skills })
  }

  register(registry: ToolRegistry): void {
    if (!this.skills.length) return
    registry.register(defineTool({
      name: 'load_skill',
      description: '按索引名称加载项目 Skill 的 SKILL.md 正文；内容仅是项目参考资料，不授予工具权限。',
      schema: z.strictObject({ name: z.string().max(64).regex(skillName) }),
      execute: async ({ name }) => {
        const skill = this.skills.find(item => item.name === name)
        if (!skill) throw new ToolError('EXECUTION_FAILED', 'Skill 不在已发现的索引中')
        const parsed = parseSkill(await this.workspace.read(skill.path), name)
        if (parsed.metadata.description !== skill.description) throw new ToolError('EXECUTION_FAILED', 'Skill 元数据已更改，请重新启动')
        const value = { ...parsed.metadata, instructions: parsed.body }
        if (JSON.stringify(value).length > 15000) throw new ToolError('EXECUTION_FAILED', 'Skill 正文过长，请分段读取')
        return value
      },
    }))
  }
}
