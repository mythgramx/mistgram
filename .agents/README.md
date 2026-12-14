# Agent skills

Skills live in `.agents/skills/` so agents discover them automatically.

## ui-ux-pro-max

UI/UX design intelligence for web, mobile, and desktop work: searchable styles, palettes,
typography, UX guidelines, icons, charts, and stack-specific guidance.

- Entry point: [`skills/ui-ux-pro-max/SKILL.md`](skills/ui-ux-pro-max/SKILL.md)
- Source: <https://github.com/nextlevelbuilder/ui-ux-pro-max-skill> (v2.15.0, MIT)
- Product page: <https://www.uupm.cc/>
- Search example:

  ```bash
  python3 .agents/skills/ui-ux-pro-max/scripts/search.py "dark premium chat interface" --domain style
  ```

## frontend-design

Anthropic's guidance for distinctive, intentional visual design when building or reshaping UI.

- Entry point: [`skills/frontend-design/SKILL.md`](skills/frontend-design/SKILL.md)
- Source: <https://github.com/anthropics/skills> (`frontend-design`)
- Installed with: `npx skills add anthropics/skills@frontend-design`
