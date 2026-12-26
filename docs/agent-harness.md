# エージェントハーネスのリポジトリ仕様

この文書は、正本の配置、evidenceとtask-stateのデータ契約、instruction budgetを定義します。共通の作業運用は実行環境の指示に従います。説明文であり、validatorや製品runtimeの代替ではありません。

## 正本、読者、責務

| 正本 | 読者 | 責務 |
|---|---|---|
| AGENTS.md、最寄りのAGENTS.md | 3製品 | Minecraft製品固有の契約と正本へのrouting |
| .agents/skills/<name>/SKILL.md | 3製品 | task固有のMinecraft観測境界、Issue品質、公開安全性 |
| docs/ai-governance/ | agent、reviewer、保守者 | 製品固有のevidence基準と文書配置 |
| この文書 | agent、保守者 | task-state、input closure、validator、instruction budget |
| scripts/validate_governance.py | CI、保守者 | 形式、存在、参照、identity、budgetのstatic検査 |

CLAUDE.md、.claude/、.cursor/は正本へ接続するrouterです。本文を複製せず、routerの不調を製品境界の緩和に使いません。

## Evidenceとinput closure

evidenceはHEAD / base、対象path、関連config、生成artifact、実行条件と結果に対応付けます。GitHubのCI・review・threadなど外部の状態は、repository上の検証結果と区別します。測定結果に後から公開用annotationを加える場合、annotationは測定scopeと区別します。

input closureは、evidenceの妥当性に関係するpath、config、artifact、conditionsの集合です。task-stateに保存されたclosureと現在の条件が一致する場合に限り、対応するcompleted evidenceを参照できます。

### 行動の受入と継続評価

[個別の受入契約](ai-governance/14-issue-quality-gate.md)で実証環境を先に指定し、単体試験と隔離Paperの証拠を版に結び付ける。完了済みの修正と、通常運転での観測機会・再発・別原因を分けて保持する。製品全体は採掘量と実掘削時間、往復・停止、死亡後の復旧、人の介入なしの達成を比較する。欠測を成功として扱わない。[発見と着手](ai-governance/15-behavior-evidence.md#発見と着手)に従い、同因の反証があれば該当する証拠と依存する判定を見直す。

## task-state/v1

cross-sessionのfield sourceは[task-state/v1 template](ai-governance/templates/task-state.json)です。status、snapshot、lane、completed evidence、input closure、measurement、publication、invalidated gates、remaining work、risks、blockersのshapeはこのtemplateとvalidatorが定義します。complete状態には未完了作業、invalidated gate、blockerがなく、evidenceがpassであることを要します。static validatorはこのdata contractを確認します。

## Minecraft runtimeの観測限界

Minecraft runtimeを使う検証では、owner、PID、process group、port、readiness、cleanupを実行条件として記録します。runtimeを使わない検証はその範囲を明記します。static validatorのPASSはtool発見、Hook注入、runtime routing、権限、実環境の成功を保証しません。

## instruction budgetとstatic validator

root AGENTS.mdは180行・16KiB、nested AGENTS.mdは100行・8KiB、adapterは30行・4KiB、canonical Skillは180行・16KiB、rootと有効なnested ruleの合計は24KiBを上限とします。source-sizeはestimateで、実際のtoken telemetryではありません。

形式、参照、frontmatter、Skill identity、task-state、budgetは[validate_governance.py](../scripts/validate_governance.py)で検査します。static検査は製品runtimeや外部サービスの状態を判定しません。

## 差分から正本を確認する

環境と作業ツリーの指示を先に読み、作業の種類に応じて必要な正本に進みます。開発計測中の `npm run dev:resume` は、基点からの差分と未追跡ファイルを調べ、リポジトリの入口から直接参照する文書の候補を `rules` に示します。変更なし、未分類のファイル、入口の変更では範囲を広げます。案内できない場合は `mandatory-instructions` を再確認対象とします。

```mermaid
flowchart TD
  A[環境と作業ツリーの指示] --> B[入口の条件・正本・参照先を照合]
  B -->|欠落・重複・競合| C[原文と適用条件を確認]
  B -->|一致| D[変更と作業内容から候補を追加]
  D --> E[下位の指示と作業固有の手順も確認]
```

`python3 scripts/evaluation_rules.py --base "$(git rev-parse origin/main)"` は既存の静的検査も実行します。過去の差分は40桁のコミットを `--base` と `--head` で指定します。正本と分類器には現在の作業ツリーを使用します。実環境の調査は `--activity live`、発言内容の確認は `--activity conversation` など、差分に表れない作業も指定します。複数の指定が可能です。

`changed` は変更に含まれる正本です。`bytes` と `all_bytes` は候補と入口の直接参照先全体のUTF-8バイト数で、入口自身を含みます。実際に確認した量、環境指示の量、トークン数は別に扱います。候補の表示は規則の適用や承認を意味しません。指示の意味の競合、下位の指示、参照先からさらに必要となる手順は個別に確認します。
