# user-profile rules

`rules.js` is the canonical, dependency-free nickname and profile-completion rule set shared by the mini program and `userAccount`.

Cloud functions cannot import files outside their upload directory. After editing `rules.js`, run:

```bash
node scripts/sync-user-profile-rules.js
```

This generates:

```text
cloudfunctions/userAccount/vendor/user-profile-rules.js
miniprogram/utils/user-profile-rules.js
```

Commit both generated copies. `node scripts/sync-user-profile-rules.js --check` verifies they match the canonical source.
