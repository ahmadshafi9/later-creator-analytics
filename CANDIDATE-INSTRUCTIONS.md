# Later Influence — Software Development Co-op

## Take-home exercise instructions

Thanks for applying. This exercise is the next step after the resume review.

**Read this entire document and your assignment's** `ASSIGNMENT.md` **fully before you start coding.** Together they explain what to build and how we evaluate the work.

---

# 1. What you received

You should have one assignment inside a folder named something like `aN-something`.

The folder contains:

- `ASSIGNMENT.md` — the actual coding exercise
- Possibly a support script, such as a mock API, data generator, or starter repository

If you were given multiple assignments to choose from, pick the one where you believe you can do your best work.

The assignments are evaluated using the same scoring approach. You do not get extra credit for choosing the one that sounds harder.

---



# 2. Time limit

**Budget:** about **three hours** of focused work.

**Hard stop:** **four hours**. Stop even if you have more work remaining — commit what you have and document what is left.

We expect a strong Level 1 and solid progress on Level 2 within about three hours. Reaching Level 3 in that window is a bonus, not the bar.

The assignments contain more work than fits in the budget on purpose. We want to see how you prioritize, what you consider important, and how you communicate what you did not have time to finish.

For example:

- A strong Level 1 and a complete Level 2
- A clear explanation of what you would do for Level 3
- Stopping on time

is better than:

- Attempting everything
- Ending up with a large, unreliable implementation
- Rushing through Level 4

If you hit the hard stop while working on something, commit what you have and document:

- Where you stopped
- What remains
- What you would do next

That explanation is part of the work being evaluated.

We do not track exactly when you started or how long you spent. We are asking you to scope your work honestly, and we may discuss your decisions later.

---



# 3. The four levels

Every assignment has four levels:


| Level         | Meaning                                           | Expected result                                 |
| ------------- | ------------------------------------------------- | ----------------------------------------------- |
| **1 — Core**  | The main functionality works correctly            | Everyone should reach this                         |
| **2 — Solid** | Edge cases, tests, and difficult data are handled | Strong candidates should finish or nearly finish this |
| **3 — Depth** | More advanced engineering work                    | Bonus depth — not expected within the time budget  |
| **4 — Open**  | Primarily written analysis rather than code       | A strong written answer is enough                  |




### Work through the levels in order

Complete the levels in order. Start with Level 1 and make sure it works correctly before moving on to Level 2 or Level 3.

The higher levels build on the earlier ones, so a strong, working Level 1 is more valuable than spending time on advanced features while core functionality is incomplete.

You do not need to complete every level. Once you have a solid implementation, use the remaining time to add depth where you can do it well.

If the foundation is incorrect, you can lose credit for both the foundation and the advanced work.

Level 4 normally asks you to **write an answer rather than build something**. Two thoughtful paragraphs about what would happen at scale are much better than a rushed implementation.

---



# 4. Using AI tools

**You are allowed and encouraged to use AI tools.** Using them thoughtfully is part of how we work; you do not need to avoid AI to impress us.

You can use tools such as:

- Claude Code
- Cursor
- GitHub Copilot
- ChatGPT
- Other tools you normally use

Later engineers use AI tools in their daily work. We are not trying to test whether you can work without them.

There is one important rule:

> **You are the engineer. The AI model is a tool.**

That means:

### Understand everything you submit

You should be able to explain every line of code you submit, including:

- Why it exists
- What it does
- What happens if it is wrong
- What you would change if necessary

If you cannot explain a piece of code, remove it or learn it well enough to defend it.

Code you cannot explain is worse than code you did not have time to write.

### Verify AI-generated work

AI tools can confidently make mistakes, particularly around:

- Edge cases
- Timezones
- Pagination
- Error handling

These are intentionally important parts of the assignments.

Do not assume generated code is correct just because it runs.

### You own the design

You are responsible for the architecture and technical decisions.

If an AI tool chose:

- Your architecture
- Your caching approach
- Your data model

and you cannot explain why those choices make sense, that will become obvious when we review the repository.

---



## Document your AI usage

Create an `AI-NOTES.md` file as described below.

Be specific and honest about:

- Which AI tools you used
- What you used them for
- What you wrote yourself
- What you delegated
- How you verified the result

Using AI does not hurt your score. Clearly demonstrating that you used it thoughtfully is much more useful to us than claiming you did not use it.

---



## How we may verify this

If you move forward, the interview will begin with you walking us through your code.

We will then ask you to make a small change to it live.

This is intended to be similar to a normal code-review request.

If you genuinely understand and drove the implementation, this should be straightforward.

If you accepted AI-generated code without understanding it, this will become difficult very quickly.

---



# 5. What to submit



## Use git

Work in a git repository. We are not looking for a polished git workflow. Normal use of version control as you build.

Commit as you go. Small, readable commits are recommended; they help us see how
you approached the problem. A single `initial commit` at the end is much less
useful.

Submit either:

- A private GitHub repository with `spencer.versteeg@later.com` and `ali@later.com` invited, or
- Reply to the email with a zip of the repository **including the** `.git` **directory**

Your commit history is part of what we review.

At the root of the repository, include the following files.

---



## `README.md`

Your README should explain:

- How to run the project from a clean clone on a machine with nothing configured
- How to run the tests
- Which levels you completed
- Which parts of each completed level you finished
- **What you did not complete and why**
- Anything you already know is broken

Be specific about unfinished work.

For example:

> No cursor pagination; offset pagination is incorrect when rows are inserted during concurrent paging, so I would switch to keyset pagination. Estimated remaining work: ~1 hour.

Knowing and clearly communicating a limitation is better than leaving us to discover it ourselves.

---



## `DECISIONS.md`

Document approximately three or four meaningful technical decisions.

For each decision:

1. Explain what you chose.
2. Explain the alternative you considered.
3. Explain why you rejected the alternative.

These should be real engineering decisions.

For example, this is **not** a useful decision:

> Used Postgres because the assignment said to.

This is a useful decision:

> Aggregated in SQL rather than JavaScript because the result set is bounded by page size while the underlying input is not.

Also include:

- At least one thing you initially got wrong
- What you changed after discovering the problem

---



## `AI-NOTES.md`

Document:

- Which AI tools you used
- What you used each tool for
- Which parts you wrote yourself
- Which parts you delegated
- **One concrete example where AI produced something wrong, misleading, or incomplete**
- How you discovered the problem
- What you changed
- Anything in the repository that you would want to understand better before shipping it

If you genuinely cannot identify an AI mistake, explain how you checked the generated work to make sure it was correct.

Half a page is enough for `DECISIONS.md`.

Half a page is enough for `AI-NOTES.md`.

We care about substance, not document length.

---



## Commits

Prefer commit messages that describe what changed. For example:

- `add creator endpoints`
- `handle engagement edge cases`
- `add postgres loader`

---



# 6. Ground rules



## Technology stack

Our standard stack is:

- TypeScript
- Node.js

Using this stack is the safest option.

If another language is genuinely your strongest language, you may use it. If you do, explain that choice in your README.

For UI work, use React.

## Dependencies

Use libraries where they make sense.

You do not need to hand-build an HTTP router to demonstrate that you can.

Keep the dependency list reasonable and be prepared to explain why you chose each important dependency.

## Keep the scope focused

Do not build things that the assignment does not ask for.

Unless your assignment specifically requires them, do not add:

- Authentication
- Deployment
- Packaging your own app in Docker / Compose
- CI

If an assignment shows a `docker run` command to start PostgreSQL (or similar), using that is fine. What we do not want is extra packaging or deployment work for your API that the assignment did not ask for.

Unnecessary scope takes time away from the work we actually want to evaluate.

## Keep UI simple

If you are doing a frontend assignment, focus on functionality.

Do not spend excessive time polishing visuals.

Plain and readable is completely acceptable.

## Do not modify support scripts

The provided support scripts are part of the fixed test setup.

Do not modify them.

If you believe a support script contains a genuine bug, leave it unchanged and mention the issue in your README.

Spotting a real problem is useful.

## Make sure the work is yours

Using a public template or tutorial as a starting point is fine as long as you tell us where it came from.

Submitting another person's project as your own is not acceptable and will end the process.

---



# 7. Questions and practical details

Questions about the assignment are welcome and do not count against you.

If something is unclear, you have two good options:

1. Ask us.
2. State the assumption you made and continue.

Either is fine.

Silently guessing is worse.

If you need additional calendar time or an accommodation, ask. It will not count against you.

When you are finished, reply to the email you received these instructions from with either:

- Your repository link, or
- Your zip file

Good luck. We are looking forward to reviewing your work.