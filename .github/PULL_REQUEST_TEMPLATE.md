## Summary

<!-- What does this change and why? Link the issue if there is one. -->

## Checklist

- [ ] `npm run lint` and `npm run format:check` pass
- [ ] `npm run build` passes (this also runs the type-check)
- [ ] `npm test` passes; pure-logic changes (scoring, engine) come with a unit test
- [ ] `npm run bundle:check` passes; only the PR closing a roadmap phase re-baselines `bundle-baseline.json` (growth justified in it, see CLAUDE.md), and every module this PR loads with `import()` has a `LAZY_ONLY` marker in `scripts/bundle-size.mjs`
- [ ] Verified the affected flow in the browser (desktop and, if UI, 375px mobile)
- [ ] Any figures / real-world claims in content are accurate and sourced
