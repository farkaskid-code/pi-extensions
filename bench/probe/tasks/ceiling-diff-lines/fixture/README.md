# diffLines

`diffLines(a, b)` computes a line diff between two arrays of strings and returns an array of operations.

Each operation is one of:
- `{ type: "equal", value }`
- `{ type: "delete", value }`
- `{ type: "insert", value }`

Algorithm:
- Compute the LCS table `dp` where `dp[i][j]` is the LCS length of `a[0..i)` and `b[0..j)`.
- Backtrack from `i = a.length, j = b.length`:
  - if `i > 0 && j > 0 && a[i-1] === b[j-1]`: emit `equal`, `i--`, `j--`
  - else if `i > 0 && (j === 0 || dp[i-1][j] >= dp[i][j-1])`: emit `delete`, `i--`
  - else: emit `insert`, `j--`
- Reverse the emitted operations.
