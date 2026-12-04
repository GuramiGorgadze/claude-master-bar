# master-bar

A Claude Code mod that adds one bar above your prompt box, in the terminal and in the Desktop app:

- **Rings** for how full the context window is (`ctx`) and how much of your 5-hour (`5h`) and 7-day (`7d`) usage limits you have used. Green under 60%, amber under 85%, red above. The Desktop app draws ring graphics (hover one for the exact figure and reset time); the terminal draws ○ ◔ ◑ ◕ ●.
- **Prompt cache**: `warm 47m` counting down from your last request, amber in the last 5 minutes, then `cold`. The countdown follows Claude Code's own expiry time (one hour on most plans).
- **✦ Master prompt**: rewrites the draft in your prompt box into a stronger, more ambitious prompt with your session's model, and puts it back in the box for you to read before sending. **Undo** restores your draft until you send; **Cancel** stops a rewrite in progress. It never overwrites a draft you kept typing in.

The bar reads only Claude Code's own figures and makes no model calls. Only a press of Master prompt calls the model, and that call counts toward your usage like any request.

Usage limits show only on a Claude subscription; with an API key the `5h` and `7d` rings show `—`. Everything shows `—` until the first reply of a session.

## Keys

Click the bar, or press ctrl+x then tab to focus it. Then `m` presses Master prompt, `u` Undo, and `x` Cancel.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install master-bar --marketplace GuramiGorgadze/claude-master-bar
```

Answer `y` to add the marketplace, then press Enter to install it for your user. The bar appears at once, and in every session after, in the terminal and in the Desktop app.

From a shell:

```
claude plugin install master-bar --marketplace GuramiGorgadze/claude-master-bar
```

In the Desktop app, where `/plugin` does not run: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `GuramiGorgadze/claude-master-bar`, then **Add plugin**.

## Develop

Run a working copy without installing it:

```
claude --plugin-dir path/to/master-bar
```

Check and test it:

```
claude plugin validate path/to/master-bar
claude plugin test path/to/master-bar
```

The tests in `tests/` cover the rings and cache countdown on both surfaces, that the bar never calls the model, and the Master prompt rewrite, Undo, Cancel, an empty box and a draft changed mid-rewrite.
