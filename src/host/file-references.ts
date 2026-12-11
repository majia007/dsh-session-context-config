/**
 * `ui:deliverable-file-references` 段的「无 present」替换正文。
 *
 * 宿主这段正文混了两类内容:教模型怎么用 `present` 交付文件,以及文件链接的书写格式。
 * 档位把 `present` 隐藏后,前半段就是死指令(工具都调不到),后半段仍然有用——所以
 * 保留该段、只换掉正文,而不是像配套段那样整段移除。
 *
 * 替换是**逐句裁剪**原正文,不是另写一套规则:文案权威仍是宿主(checkout 的
 * `packages/deliverables/deliverable-file-references/src/index.ts`),宿主改文案后
 * 这里要跟着改。裁剪掉的三句都只在有 `present` 时成立:
 * - "Do not call present just to list edited source files…"
 * - "Use present to publish complete deliverables…"
 * - "Avoid repeating results already shown inline unless the separate card adds useful access."
 */
export const FILE_REFERENCES_SECTION = 'ui:deliverable-file-references'

/** 交付物工具名:它的终态决定用原正文还是替换正文。 */
export const PRESENT_TOOL_NAME = 'present'

/** 去掉 `present` 相关句子后的正文;其余句子与宿主原文逐字一致。 */
export const FORMAT_ONLY_FILE_REFERENCES = 'Prefer showing the primary results within your final response alongside a brief explanation. '
  + 'Use ![Description](</absolute/path/to/image.png>) when an image supports an explanation or comparison. Use [Description](</absolute/path/to/image.png>) when referring to an image or listing files. Enclose Markdown file destinations in angle brackets, especially paths containing spaces. '
  + 'Outside commands, configuration expressions, and code blocks, link every mention of an existing file, including repeats and tables, to its absolute path; append #L24 or #L24-L30 to the target for known lines. '
  + 'Use the filename or a clear alias as the label, adding only enough parent directories to distinguish files; keep full paths out of labels. Default to the name alone; when precise locations matter, append :24 or :24–30, with no # or L in the line suffix.'

/**
 * 宿主原文的首句,用作「这段正文仍是已知基线」的判据。
 *
 * 宿主升级改了文案时**不替换**:宁可多注入一句 present 指令(工具不可用时模型自己会忽略),
 * 也不要拿过时的替换文本盖掉宿主新增的规则。
 */
const HOST_BASELINE_PREFIX = 'Prefer showing the primary results within your final response'

/** 装配结果里带段名的最小形状(只读 name/text)。 */
interface SectionLike {
  name?: unknown
  text?: unknown
}

/**
 * `present` 不可用时,把交付物段换成只讲链接格式的正文。
 *
 * 返回原对象(未命中时对象身份不变),调用方据此省掉一次重建。面板的干跑装配也走
 * 同一条路径,所以面板悬停看到的就是真实注入文本。
 * @param assembly - 一次装配结果(至少含 `sections`)。
 * @param presentOff - 该 agent 所属档位里 `present` 是否终态为关闭。
 * @returns 可能替换过正文的装配结果。
 */
export function withFormatOnlyFileReferences<T extends { sections?: SectionLike[] }>(
  assembly: T,
  presentOff: boolean,
): T {
  if (!presentOff || !Array.isArray(assembly.sections)) return assembly
  let changed = false
  const sections = assembly.sections.map((entry) => {
    if (String(entry?.name ?? '') !== FILE_REFERENCES_SECTION) return entry
    // 宿主改过文案(首句对不上基线)时不动,理由见 HOST_BASELINE_PREFIX。
    if (typeof entry.text !== 'string' || !entry.text.startsWith(HOST_BASELINE_PREFIX)) return entry
    changed = true
    return { ...entry, text: FORMAT_ONLY_FILE_REFERENCES }
  })
  return changed ? { ...assembly, sections } : assembly
}
