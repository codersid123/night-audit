# Night Audit: learning notes

Reference notes for each module. Written with Claude's help.

## 1. Project base (config.ts, log.ts, types.ts)

**What it does:** config.ts reads settings from .env, log.ts writes timestamped lines to runs/<runId>/run.log, and types.ts defines the data shapes the modules share.

**Key ideas**
- Fail fast: a wrong setting stops the program at the start, not in the middle of the night.
- Secret redaction: the log replaces known secret values with [REDACTED], because runs/ is public.
- Secrets are read only when needed, so the scout can run without a GitHub token.
- Boundary values: bugs often hide at the edge of a rule. For "must be 1 or more", test 0 and 1.

**Mistakes we found**
- A blank TARGET_REPO_PATH was kept as empty text, because ?? only replaces null and undefined.
- MAX_COST_USD=Infinity was accepted, which would remove the spending limit.
- Changing num < 1 to num <= 1 broke no test. We added a test that uses the value 1.

## 2. Breaker (breaker.ts)

**What it does:** runs StrykerJS on chosen lines, reads reports/mutation.json, and returns the gaps.

**Words**
- Mutant: a copy of the code with one small planted bug.
- Killed: a test failed, so the bug was caught.
- Survived: tests ran that code, but none failed.
- NoCoverage: no test ran that code.
- Gap: our word for a mutant that is Survived or NoCoverage.

**How it works**
1. runBreaker deletes the old report, so old results are never read as new ones.
2. It runs the repo's own StrykerJS with a timeout and without our secret keys.
3. parseReport turns the report into a list. Report columns start at 1 and JavaScript text positions start at 0, so it subtracts 1.
4. findGaps keeps only Survived and NoCoverage.

**Mistakes we found**
- The line range was sent as 106:108 instead of 106-108. Our tests passed because they used a fake StrykerJS that accepts anything. Reading the code found it, and a run on the real ufo code confirmed the fix.
- A relative repo path would not have worked, because the program had already moved into that folder.

**Interview questions**

Q: What is the difference between code coverage and mutation testing?
A: Coverage shows which code ran during the tests. Mutation testing shows whether the tests would notice if that code were wrong. In ufo, the tests ran isScriptProtocol, but replacing its result with "return true" failed no test. The line was covered but not properly tested.

Q: Does every surviving mutant mean a missing test?
A: No. Some changes do not alter what the program does, so no test can catch them. These are called equivalent mutants. Our analyst agent tries to remove them before we pay a model to write tests.

Q: Why use a fake StrykerJS in tests, and what is the risk?
A: A fake is fast and lets us test failures such as timeouts. The risk is that it accepts wrong commands, so we also run the real tool at least once.

## 3. Scout (scout.ts)

**What it does:** turns the long list of gaps into a to-do list of small jobs called cases, saved in state/queue.json. On ufo it found 176 gaps from 29 commits and made 52 cases.

**How it works**
1. Check that ufo is on main with no unsaved changes, so we test the official code.
2. Run the breaker on all of src/ and keep the gaps.
3. Use git blame to find which commit last changed each gap's line.
4. Put gaps from the same commit together, with at most 5 in a case. Every commit's first case goes to the front.
5. Save the list to a temporary file, then rename it, so a crash cannot leave a half-written list.

**Why save the list:** after a crash, the program continues with the same list. Building it took 2 min 46 s. Reusing it took half a second.

**Mistakes we found**
- When git blame failed, the code made up a commit id. Now it stops with an error.
- Zero planted bugs looked the same as zero gaps. Now zero planted bugs is an error.
- Sorting could depend on the computer's language. Now the order is always the same.

**Interview question**
Q: Why is "0 gaps" not always good news?
A: It can mean the tests caught every planted bug, or that no bugs were planted because the tool failed. The program must tell these apart.

## 4. Tirion caller (tirion.ts, repo.ts)

**What it does:** resets ufo to a clean copy of main on the case's branch, writes a job file (rules first, then the gaps), runs Tirion without a person, and turns its exit code and JSON into a simple result.

**Key ideas**
- Coding agent: an AI that reads files, edits them and runs commands in a loop until the job is done.
- Unattended safety: --access workspace lets Tirion edit only inside ufo. --prompt-permission-mode fail-on-ask makes it stop instead of waiting for a person. The judge then checks that only the test file changed.
- Least privilege: Tirion's process gets no GitHub or Sonar token.
- ufo lives outside the project, because tools inside it found night-audit's node_modules and Tirion's run was refused.
- Exit codes: 0 done, 1 failed, 75 lost connection (retry later), 143 timed out.

**Mistakes we found**
- The code read cost and tokens from the wrong place in Tirion's JSON, so every case would have cost "$0". The fake Tirion used JSON that the AI had guessed. We fixed it by testing with real output.
- The job told Tirion to write to a file literally named <caseId>.

## 5. Judge (judge.ts, feedback.ts)

**What it does:** decides whether Tirion's tests are real, with plain code, no AI. Four checks, cheapest first; it stops at the first failure and undoes everything:
1. only_test_file: only test/night-audit/<caseId>.test.ts changed, nothing committed
2. full_suite: all of ufo's tests pass
3. gaps_killed: StrykerJS plants the same bugs again, and at least one is now Killed
4. not_flaky: the new test passes 10 times in a row

**Real example:** Tirion once said "done" with tests that only used inputs starting with a slash. Both the correct and the broken regex give the same answer there, so the bug Survived. The judge rejected it. Another run used withoutBase("/base?foo=/bar", "/base"), where the answers differ, and the judge passed it.

**Words**
- Killed: a test detected the planted bug. The bug is temporary, so no code is fixed. Night Audit only adds tests.
- Flaky test: one that sometimes passes and sometimes fails without any code change.

**Interview questions**

Q: Why not let the AI decide whether its own tests are good?
A: The AI can be wrong while sounding sure. In our project, Tirion reported success with a test that caught nothing. The judge checks the result with code: it plants the bug again and sees whether the test fails.

Q: What makes a test catch a bug?
A: It uses an input where the correct code and the broken code give different results. If both give the same answer, the test cannot tell them apart.
