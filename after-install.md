## Glide is installed

Do not enable it together with hermes-tern in one profile: both register the same tools.

Open a Tern pane and run:

```sh
hermes glide
```

**Pull requests (optional).** The PRs the agent links open beside the chat in Tern's PR plugin, which reads GitHub with the GitHub CLI (`gh`). Install it once per machine:

```sh
tern plugin install github.com/alt-glitch/tern-plugins/prs
```

The chat works without it; the PR pill then opens PRs on GitHub.
