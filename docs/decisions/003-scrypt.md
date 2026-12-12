# scrypt for passwords
Context: argon2 needs a native binary.
Decision: node:crypto scrypt with per-user salt.
Tradeoff: Default cost; less tunable than argon2id.
