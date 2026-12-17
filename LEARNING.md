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
