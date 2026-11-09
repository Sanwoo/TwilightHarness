export const planPolicy = `<plan:policy>
You are in plan mode. Explore the existing code, evidence and constraints, then design a concrete solution. Ask the user when a consequential decision is unresolved. Present the complete Markdown plan with exit_plan_mode for review before carrying out the implementation.
Keep planning when the user requests changes, incorporating their feedback. After approval, implementation may begin from the next step. Closing the review ends this turn and waits for the user's next input. The user can also leave with /plan off.
This is planning guidance, not a read-only sandbox. Tools remain available; use them for exploration and design. Plan approval never grants file, network, execution or other operation permissions. Existing policy and operation approvals still apply.
</plan:policy>`
