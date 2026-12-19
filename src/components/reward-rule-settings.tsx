'use client'

import { type ReactElement, useState } from 'react'
import {
  deleteRewardRuleAction,
  saveRewardRuleAction,
  saveXpRuleRowAction,
} from '@/app/dashboard/(protected)/settings/rewards/actions'
import { AlertConfirmButton } from '@/components/action-buttons'
import { CrudSheet } from '@/components/crud-sheet'
import { SheetForm } from '@/components/sheet-layout'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { LoadingButton } from '@/components/ui/loading-button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import type { listRewardRules } from '@/modules/learning-rewards/admin-rule-service'
import {
  xpQuestionTypeLabels,
  xpQuestionTypes,
  xpRuleCodes,
} from '@/modules/learning-rewards/rule-registry'

type Rule = Awaited<ReturnType<typeof listRewardRules>>[number]

function RemoveRule({ rule }: { rule: Rule }) {
  const override = Boolean(rule.questionType)
  return (
    <AlertConfirmButton
      action={async () => {
        const data = new FormData()
        data.set('eventCode', rule.code)
        if (rule.questionType) data.set('questionType', rule.questionType)
        return deleteRewardRuleAction({}, data)
      }}
      triggerLabel={override ? '恢复默认' : '删除规则'}
      title={override ? '恢复全局默认值？' : '删除这条全局规则？'}
      description={
        override
          ? '删除本题型的单独配置，之后按全局规则计算奖励。'
          : rule.code === 'repeatPracticeDailyLimit'
            ? '删除后重复练习将不再获得 XP。其他规则保持不变。'
            : '删除后这条全局规则不再发放奖励；题型单独配置保持不变。'
      }
      confirmLabel={override ? '恢复默认' : '删除规则'}
      triggerVariant={override ? 'outline' : 'destructive'}
      triggerSize="default"
      confirmVariant={override ? 'default' : 'destructive'}
    />
  )
}

function RuleEditor({ rule, trigger }: { rule: Rule; trigger?: ReactElement }) {
  const id = `${rule.code}-${rule.questionType ?? 'global'}`
  return (
    <CrudSheet
      action={saveRewardRuleAction}
      trigger={
        trigger ?? (
          <Button variant="outline" size="sm">
            {rule.configured ? '编辑' : rule.questionType ? '单独配置' : '配置'}
          </Button>
        )
      }
      title={rule.label}
      description={
        rule.questionType ? `${xpQuestionTypeLabels[rule.questionType]} · 单独配置` : '全局规则'
      }
      contentClassName="data-[side=right]:w-full sm:max-w-md"
    >
      {({ state, formAction, pending }) => (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <SheetForm
            action={formAction}
            actions={
              <>
                <LoadingButton type="submit" loading={pending} loadingLabel="正在保存奖励规则…">
                  保存规则
                </LoadingButton>
                {rule.configured ? <RemoveRule rule={rule} /> : null}
              </>
            }
          >
            <input type="hidden" name="eventCode" value={rule.code} />
            {rule.questionType ? (
              <input type="hidden" name="questionType" value={rule.questionType} />
            ) : null}
            <FieldSet disabled={pending}>
              <Field data-invalid={Boolean(state.fieldErrors?.amount)}>
                <FieldLabel htmlFor={`${id}-amount`}>
                  {rule.code === 'repeatPracticeDailyLimit' ? '每日额度' : '奖励数值'}（{rule.unit}
                  ）
                </FieldLabel>
                <Input
                  id={`${id}-amount`}
                  name="amount"
                  type="number"
                  min={0}
                  max={1_000_000}
                  step={1}
                  required
                  defaultValue={rule.amount ?? ''}
                  aria-invalid={Boolean(state.fieldErrors?.amount)}
                  aria-describedby={state.fieldErrors?.amount ? `${id}-amount-error` : undefined}
                />
                <FieldError id={`${id}-amount-error`}>
                  {state.fieldErrors?.amount?.join('；')}
                </FieldError>
              </Field>
              {rule.hasThreshold ? (
                <Field data-invalid={Boolean(state.fieldErrors?.thresholdPercent)}>
                  <FieldLabel htmlFor={`${id}-threshold`}>达标阈值（%）</FieldLabel>
                  <Input
                    id={`${id}-threshold`}
                    name="thresholdPercent"
                    type="number"
                    min={0}
                    max={100}
                    step={1}
                    required
                    defaultValue={rule.thresholdPercent ?? ''}
                    aria-invalid={Boolean(state.fieldErrors?.thresholdPercent)}
                    aria-describedby={
                      state.fieldErrors?.thresholdPercent ? `${id}-threshold-error` : undefined
                    }
                  />
                  <FieldError id={`${id}-threshold-error`}>
                    {state.fieldErrors?.thresholdPercent?.join('；')}
                  </FieldError>
                </Field>
              ) : null}
              <Field orientation="horizontal">
                <Checkbox id={`${id}-enabled`} name="enabled" defaultChecked={rule.enabled} />
                <FieldLabel htmlFor={`${id}-enabled`}>启用</FieldLabel>
              </Field>
            </FieldSet>
            {state.error ? <FieldError>{state.error}</FieldError> : null}
          </SheetForm>
        </div>
      )}
    </CrudSheet>
  )
}

function RuleStatus({ rule }: { rule: Rule }) {
  return (
    <Badge variant="status">
      <BadgeDot tone={rule.configured && rule.enabled ? 'success' : 'neutral'} />
      <BadgeLabel>
        {!rule.configured
          ? rule.questionType
            ? '沿用全局'
            : '未配置'
          : rule.enabled
            ? '已启用'
            : '已停用'}
      </BadgeLabel>
    </Badge>
  )
}

export function RewardRuleSettings({
  rules,
}: {
  rules: Awaited<ReturnType<typeof listRewardRules>>
}) {
  const rows = rules.filter((rule) => rule.questionType === null)
  return (
    <div className="space-y-4">
      <div className="overflow-hidden rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>规则</TableHead>
              <TableHead>数值</TableHead>
              <TableHead>达标阈值</TableHead>
              <TableHead>状态</TableHead>
              <TableHead className="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((rule) => (
              <TableRow key={`${rule.code}-global-${rule.updatedAt?.toISOString() ?? 'unset'}`}>
                <TableCell className="font-medium">{rule.label}</TableCell>
                <TableCell className="tabular-nums">
                  {rule.amount === null ? '—' : `${rule.amount} ${rule.unit}`}
                </TableCell>
                <TableCell className="tabular-nums">
                  {rule.thresholdPercent === null ? '—' : `${rule.thresholdPercent}%`}
                </TableCell>
                <TableCell>
                  <RuleStatus rule={rule} />
                </TableCell>
                <TableCell className="text-right">
                  <div className="flex items-center justify-end gap-2">
                    <RuleEditor rule={rule} />
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <p className="text-sm text-muted-foreground">
        未配置或已停用的全局规则不发放奖励；重复练习每日上限未启用或为 0 时，不发放重复练习 XP。
      </p>
    </div>
  )
}

function globalXp(rule: Rule | undefined) {
  if (!rule?.configured) return { amount: 0, note: '全局未配置' }
  if (!rule.enabled) return { amount: 0, note: '全局已停用' }
  return { amount: rule.amount ?? 0, note: null }
}

function XpRuleFields({
  rule,
  global,
  index,
  fieldErrors,
}: {
  rule: Rule
  global: Rule
  index: number
  fieldErrors?: Record<string, string[]>
}) {
  const inherited = globalXp(global)
  const [mode, setMode] = useState<'inherit' | 'custom' | 'disabled'>(
    rule.questionType && !rule.configured ? 'inherit' : rule.enabled ? 'custom' : 'disabled',
  )
  const [amount, setAmount] = useState(String(rule.amount ?? inherited.amount))
  // Disabling keeps the amount just typed, falling back to the saved one when the field is blank.
  const disabledAmount = amount.trim() === '' ? String(rule.amount ?? inherited.amount) : amount
  const id = `${rule.questionType ?? 'global'}-${rule.code}`
  const modeErrors = fieldErrors?.[`rules.${index}.mode`]
  const amountErrors = fieldErrors?.[`rules.${index}.amount`]
  return (
    <FieldSet>
      <FieldLegend variant="label">{global.label}</FieldLegend>
      <div className="grid grid-cols-2 gap-3">
        <Field data-invalid={Boolean(modeErrors)}>
          <FieldLabel htmlFor={`${id}-mode`}>配置方式</FieldLabel>
          <Select
            name={`mode:${rule.code}`}
            value={mode}
            onValueChange={(value) => {
              if (value === 'inherit' || value === 'custom' || value === 'disabled') setMode(value)
            }}
            items={[
              ...(rule.questionType ? [{ value: 'inherit', label: '沿用全局' }] : []),
              { value: 'custom', label: rule.questionType ? '单独配置' : '启用' },
              { value: 'disabled', label: '停用' },
            ]}
          >
            <SelectTrigger
              id={`${id}-mode`}
              aria-invalid={Boolean(modeErrors)}
              aria-describedby={modeErrors ? `${id}-mode-error` : undefined}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {rule.questionType ? <SelectItem value="inherit">沿用全局</SelectItem> : null}
              <SelectItem value="custom">{rule.questionType ? '单独配置' : '启用'}</SelectItem>
              <SelectItem value="disabled">停用</SelectItem>
            </SelectContent>
          </Select>
          <FieldError id={`${id}-mode-error`}>{modeErrors?.join('；')}</FieldError>
        </Field>
        <Field data-invalid={Boolean(amountErrors)}>
          <FieldLabel htmlFor={`${id}-amount`}>奖励数值（XP）</FieldLabel>
          <Input
            id={`${id}-amount`}
            name={mode === 'custom' ? `amount:${rule.code}` : undefined}
            type="number"
            min={0}
            max={1_000_000}
            step={1}
            required={mode === 'custom'}
            disabled={mode !== 'custom'}
            value={
              mode === 'inherit' ? inherited.amount : mode === 'disabled' ? disabledAmount : amount
            }
            onChange={(event) => setAmount(event.target.value)}
            aria-invalid={Boolean(amountErrors)}
            aria-describedby={amountErrors ? `${id}-amount-error` : undefined}
          />
          {mode === 'disabled' ? (
            <input type="hidden" name={`amount:${rule.code}`} value={disabledAmount} />
          ) : null}
          <FieldError id={`${id}-amount-error`}>{amountErrors?.join('；')}</FieldError>
        </Field>
      </div>
      {mode === 'inherit' ? (
        <FieldDescription>{inherited.note ?? '保存后随全局默认值调整。'}</FieldDescription>
      ) : mode === 'disabled' ? (
        <FieldDescription>该项不发放 XP，数值保留供重新启用。</FieldDescription>
      ) : null}
    </FieldSet>
  )
}

function XpRowEditor({
  globals,
  rules,
  questionType,
}: {
  globals: Rule[]
  rules: Rule[]
  questionType: (typeof xpQuestionTypes)[number] | null
}) {
  return (
    <CrudSheet
      action={saveXpRuleRowAction}
      trigger={
        <Button variant="outline" size="sm">
          编辑
        </Button>
      }
      title={questionType ? `${xpQuestionTypeLabels[questionType]} XP` : '全局默认 XP'}
      description="修改首次练习、复习或重练与主动答对加成"
    >
      {({ state, formAction, pending }) => (
        <SheetForm
          action={formAction}
          disabled={pending}
          actions={
            <LoadingButton type="submit" loading={pending} loadingLabel="正在保存 XP 配置…">
              保存配置
            </LoadingButton>
          }
        >
          {questionType ? <input type="hidden" name="questionType" value={questionType} /> : null}
          {globals.map((global, index) => {
            const rule = rules.find((item) => item.code === global.code) ?? global
            return (
              <XpRuleFields
                key={global.code}
                global={global}
                rule={rule}
                index={index}
                fieldErrors={state.fieldErrors}
              />
            )
          })}
          <FieldError>{state.fieldErrors?.rules?.join('；')}</FieldError>
          {state.error ? <FieldError>{state.error}</FieldError> : null}
        </SheetForm>
      )}
    </CrudSheet>
  )
}

/** Read-only XP values, with one editor for each complete row. */
export function QuestionXpMatrix({
  rules,
}: {
  rules: Awaited<ReturnType<typeof listRewardRules>>
}) {
  const globals = rules.filter(
    (rule) => rule.questionType === null && (xpRuleCodes as readonly string[]).includes(rule.code),
  )
  return (
    <div className="space-y-4">
      <div className="overflow-hidden rounded-lg border">
        <Table aria-label="题型 XP 配置">
          <TableCaption className="text-left">
            单位：XP。灰色数值沿用全局；复习或重练仍受每日上限约束。
          </TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">题型</TableHead>
              {globals.map((global) => (
                <TableHead key={global.code} scope="col">
                  {global.label}
                </TableHead>
              ))}
              <TableHead scope="col" className="text-right">
                操作
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow>
              <TableHead scope="row">全局默认</TableHead>
              {globals.map((global) => {
                const inherited = globalXp(global)
                return (
                  <TableCell key={global.code}>
                    <span className="tabular-nums">{inherited.note ?? inherited.amount}</span>
                  </TableCell>
                )
              })}
              <TableCell className="text-right">
                <div className="flex items-center justify-end gap-2">
                  <XpRowEditor
                    key={globals.map((rule) => rule.updatedAt?.toISOString() ?? 'unset').join(':')}
                    globals={globals}
                    rules={globals}
                    questionType={null}
                  />
                </div>
              </TableCell>
            </TableRow>
            {xpQuestionTypes.map((questionType) => (
              <TableRow key={questionType}>
                <TableHead scope="row">{xpQuestionTypeLabels[questionType]}</TableHead>
                {globals.map((global) => {
                  const rule = rules.find(
                    (item) => item.code === global.code && item.questionType === questionType,
                  )
                  return (
                    <TableCell key={global.code}>
                      {rule ? (
                        <span
                          className={
                            !rule.configured ? 'tabular-nums text-muted-foreground' : 'tabular-nums'
                          }
                          title={
                            !rule.configured ? '沿用全局' : rule.enabled ? '单独配置' : '已停用'
                          }
                        >
                          {!rule.configured
                            ? (globalXp(global).note ?? globalXp(global).amount)
                            : rule.enabled
                              ? (rule.amount ?? 0)
                              : '已停用'}
                          <span className="sr-only">
                            {!rule.configured ? '，沿用全局' : rule.enabled ? '，单独配置' : ''}
                          </span>
                        </span>
                      ) : null}
                    </TableCell>
                  )
                })}
                <TableCell className="text-right">
                  <div className="flex items-center justify-end gap-2">
                    <XpRowEditor
                      key={rules
                        .filter((rule) => rule.questionType === questionType)
                        .map((rule) => rule.updatedAt?.toISOString() ?? 'unset')
                        .join(':')}
                      globals={globals}
                      rules={rules.filter((rule) => rule.questionType === questionType)}
                      questionType={questionType}
                    />
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
