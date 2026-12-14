/**
 * 按 Agent 放行工具的静态定义(生成文件,勿手改)。
 *
 * 来源:deepseek-harness 0.3.0-rc.1 的 docs/tool-catalog.md 与 web-app preset 声明。
 * 重新生成:在包目录执行 `node scripts/gen-dynamic-tools.mjs`(checkout 路径用 DSH_SRC 覆盖)。
 *
 * 这批工具(exit_plan_mode / web_fetch / web_search / document_* / team_task_*)
 * 注册在上游 AgentToolRegistry 里,只对被放行的单个 Agent 可见,目录枚举不到:
 * 平时由无作用域视图与 live Agent 视图补读定义,两者都拿不到时用这份静态表兜底
 * (描述与参数只需支撑面板展示与体量估算,运行期判定仍用 Agent 上的真定义)。
 * presets 为 null 表示全局行注册、全部 preset 可达;否则为声明了该包的 preset id 列表。
 */
export interface DynamicToolDefinition {
  name: string
  pkg: string
  description: string
  parameters: unknown
  presets: readonly string[] | null
}

export const DYNAMIC_TOOL_DEFINITIONS: readonly DynamicToolDefinition[] = [
  {
    "name": "document_convert",
    "pkg": "@deepseek-ai/dsh-tool-document",
    "description": "Convert a document to another format. Return a temporary file to copy to its destination with the shell.",
    "parameters": {
      "type": "object",
      "properties": {
        "input": {
          "type": "string",
          "description": "Path to doc, docx, odt, xls, xlsx, ods, ppt, pptx, or odp; not modified."
        },
        "format": {
          "type": "string",
          "description": "Word: pdf, docx, odt, txt. Excel: pdf, xlsx, ods, csv. PowerPoint: pdf, pptx, odp.",
          "enum": [
            "pdf",
            "docx",
            "odt",
            "txt",
            "xlsx",
            "ods",
            "csv",
            "pptx",
            "odp"
          ]
        },
        "sheet": {
          "type": "string",
          "description": "Exact worksheet name for CSV only; required when the workbook has several sheets."
        }
      },
      "required": [
        "input",
        "format"
      ]
    },
    "presets": [
      "standard",
      "ptc"
    ]
  },
  {
    "name": "document_recalculate",
    "pkg": "@deepseek-ai/dsh-tool-document",
    "description": "Recalculate spreadsheet formulas. Return a temporary workbook to copy to its destination with the shell.",
    "parameters": {
      "type": "object",
      "properties": {
        "input": {
          "type": "string",
          "description": "Path to an xls, xlsx, or ods workbook; not modified."
        },
        "format": {
          "type": "string",
          "description": "Output workbook format.",
          "enum": [
            "xlsx",
            "ods"
          ]
        }
      },
      "required": [
        "input",
        "format"
      ]
    },
    "presets": [
      "standard",
      "ptc"
    ]
  },
  {
    "name": "document_render",
    "pkg": "@deepseek-ai/dsh-tool-document",
    "description": "Render document pages, slides, or worksheet areas as images you can view.",
    "parameters": {
      "type": "object",
      "properties": {
        "input": {
          "type": "string",
          "description": "Path to doc, docx, odt, xls, xlsx, ods, ppt, pptx, odp, or pdf; not modified."
        },
        "pages": {
          "type": "array",
          "description": "Distinct one-based pages or slides; omit for all. Spreadsheets use sheet and range instead.",
          "items": {
            "type": "integer"
          }
        },
        "sheet": {
          "type": "string",
          "description": "Exact worksheet name; omit to render every visible sheet."
        },
        "range": {
          "type": "string",
          "description": "A1 range, such as A1:H40; requires sheet. Omit for the used area."
        },
        "dpi": {
          "type": "integer",
          "description": "Resolution from 24 to 600; default 144."
        },
        "renderer": {
          "type": "string",
          "description": "Rendering backend; omit to use the first available for this file type. poppler renders pdf only.",
          "enum": [
            "libreoffice",
            "poppler"
          ]
        }
      },
      "required": [
        "input"
      ]
    },
    "presets": [
      "standard",
      "ptc"
    ]
  },
  {
    "name": "exit_plan_mode",
    "pkg": "@deepseek-ai/dsh-plan-mode",
    "description": "Use only in plan mode. Present your plan for the user's review and, on approval, leave plan mode. The user may approve (carry out the plan from your next step) or keep planning — their feedback comes back in the tool result; revise and present again.",
    "parameters": {
      "type": "object",
      "properties": {
        "plan": {
          "type": "string",
          "description": "The complete plan, as markdown, starting with a # heading that names it."
        }
      },
      "required": [
        "plan"
      ]
    },
    "presets": [
      "standard",
      "ptc"
    ]
  },
  {
    "name": "team_task_create",
    "pkg": "@deepseek-ai/dsh-tool-agent-team",
    "description": "Create one unowned pending task on the shared Team task board.",
    "parameters": {
      "type": "object",
      "properties": {
        "subject": {
          "type": "string",
          "description": "Concise task title."
        },
        "description": {
          "type": "string",
          "description": "Complete task details and acceptance criteria."
        },
        "blocked_by": {
          "type": "array",
          "description": "Task ids that must complete first.",
          "items": {
            "type": "string"
          }
        },
        "write_scopes": {
          "type": "array",
          "description": "Advisory file or directory prefixes relative to the workspace root; no absolute paths or \"..\" segments. Omit or pass [] if no workspace files will be modified.",
          "items": {
            "type": "string"
          }
        }
      },
      "required": [
        "subject",
        "description"
      ]
    },
    "presets": null
  },
  {
    "name": "team_task_get",
    "pkg": "@deepseek-ai/dsh-tool-agent-team",
    "description": "Read the complete latest value of one shared task before changing or executing it.",
    "parameters": {
      "type": "object",
      "properties": {
        "task_id": {
          "type": "string",
          "description": "Shared task id."
        }
      },
      "required": [
        "task_id"
      ]
    },
    "presets": null
  },
  {
    "name": "team_task_list",
    "pkg": "@deepseek-ai/dsh-tool-agent-team",
    "description": "List shared tasks, including readiness, owner, revision, blockers, and write-scope warnings.",
    "parameters": {
      "type": "object",
      "properties": {
        "status": {
          "type": "string",
          "description": "Optional exact status filter.",
          "enum": [
            "pending",
            "in_progress",
            "completed"
          ]
        },
        "owner": {
          "type": "string",
          "description": "Optional owner agent name filter; cannot be combined with unowned."
        },
        "unowned": {
          "type": "boolean",
          "description": "Filter tasks by whether they have no owner; cannot be combined with owner."
        },
        "ready": {
          "type": "boolean",
          "description": "Optional readiness filter."
        },
        "cursor": {
          "type": "integer",
          "description": "Zero-based result offset. Defaults to 0."
        },
        "limit": {
          "type": "integer",
          "description": "Number of rows, 1 through 100. Defaults to 50."
        }
      }
    },
    "presets": null
  },
  {
    "name": "team_task_update",
    "pkg": "@deepseek-ai/dsh-tool-agent-team",
    "description": "Compare-and-set a shared task action using the latest revision from team_task_get or team_task_list.",
    "parameters": {
      "type": "object",
      "properties": {
        "task_id": {
          "type": "string",
          "description": "Shared task id."
        },
        "expected_revision": {
          "type": "integer",
          "description": "Current task revision used as the CAS precondition."
        },
        "action": {
          "type": "string",
          "description": "Task transition to apply.",
          "enum": [
            "claim",
            "release",
            "edit",
            "set_dependencies",
            "complete",
            "reopen",
            "reassign",
            "delete"
          ]
        },
        "subject": {
          "type": "string",
          "description": "Replacement title for edit."
        },
        "description": {
          "type": "string",
          "description": "Replacement details for edit."
        },
        "blocked_by": {
          "type": "array",
          "description": "Complete blocker list for set_dependencies.",
          "items": {
            "type": "string"
          }
        },
        "write_scopes": {
          "type": "array",
          "description": "Replacement workspace-relative write scopes for edit. Omit to keep current scopes; [] clears them.",
          "items": {
            "type": "string"
          }
        },
        "owner": {
          "type": "string",
          "description": "Agent name of the root or any continuable descendant for root-only reassign; omit to unassign."
        }
      },
      "required": [
        "task_id",
        "expected_revision",
        "action"
      ]
    },
    "presets": null
  },
  {
    "name": "web_fetch",
    "pkg": "@deepseek-ai/dsh-tool-web",
    "description": "Fetch the content of a specific HTTP(S) URL and return it decoded to text.",
    "parameters": {
      "type": "object",
      "properties": {
        "url": {
          "type": "string",
          "description": "The HTTP(S) URL to fetch."
        }
      },
      "required": [
        "url"
      ]
    },
    "presets": [
      "standard",
      "ptc",
      "chat"
    ]
  },
  {
    "name": "web_search",
    "pkg": "@deepseek-ai/dsh-tool-web",
    "description": "Search the web for current information. Returns an optional summary answer and a list of source URLs.",
    "parameters": {
      "type": "object",
      "properties": {
        "queries": {
          "type": "array",
          "description": "1–10 search queries; their results are merged.",
          "items": {
            "type": "string"
          }
        }
      },
      "required": [
        "queries"
      ]
    },
    "presets": [
      "standard",
      "ptc",
      "chat"
    ]
  },
]
