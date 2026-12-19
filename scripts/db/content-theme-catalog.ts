import type postgres from 'postgres'

function canonicalConstraint(definition: string) {
  if (!definition.startsWith('CHECK (')) return definition
  // pg_dump/reparse can flatten AND trees. Normalize only conjunctions of simple numeric
  // comparisons; retain parentheses for OR, arithmetic, functions, CASE and all other SQL.
  const expression = definition.slice('CHECK '.length).replace(/[()]/g, '').trim()
  const terms = expression.split(/\s+AND\s+/)
  return terms.every((term) => /^"?[a-z_][a-z_0-9]*"?\s*(?:>=|<=|<>|=|>|<)\s*-?\d+$/i.test(term))
    ? `CHECK (${terms.join(' AND ')})`
    : definition
}

/** Compare logical definitions, including permissions, independent of column order/schema name. */
export async function captureCatalog(connection: postgres.Sql, schema = 'public') {
  const queries = {
    schema: `select n.nspacl::text as acl,pg_get_userbyid(n.nspowner) as owner
      from pg_namespace n where n.nspname=$1`,
    columns: `select c.relname,a.attname,format_type(a.atttypid,a.atttypmod) as type,
      a.attnotnull,pg_get_expr(d.adbin,d.adrelid) as default
      from pg_class c join pg_namespace n on n.oid=c.relnamespace
      join pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
      left join pg_attrdef d on d.adrelid=c.oid and d.adnum=a.attnum
      where n.nspname=$1 and c.relkind in ('r','p') order by c.relname,a.attname`,
    constraints: `select c.relname,k.conname,pg_get_constraintdef(k.oid) as definition,k.convalidated
      from pg_constraint k join pg_class c on c.oid=k.conrelid join pg_namespace n on n.oid=c.relnamespace
      where n.nspname=$1 order by c.relname,k.conname`,
    indexes: `select tablename,indexname,indexdef from pg_indexes where schemaname=$1 order by indexname`,
    functions: `select p.proname,pg_get_functiondef(p.oid) as definition,p.proacl::text as acl,
      pg_get_userbyid(p.proowner) as owner from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname=$1 order by p.proname`,
    triggers: `select c.relname,t.tgname,pg_get_triggerdef(t.oid) as definition,t.tgenabled
      from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
      where n.nspname=$1 and not t.tgisinternal order by c.relname,t.tgname`,
    enums: `select t.typname,e.enumlabel,e.enumsortorder from pg_type t
      join pg_enum e on e.enumtypid=t.oid join pg_namespace n on n.oid=t.typnamespace
      where n.nspname=$1 order by t.typname,e.enumsortorder`,
    relations: `select c.relname,c.relkind,c.relacl::text as acl,pg_get_userbyid(c.relowner) as owner
      from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname=$1 and c.relkind in ('r','p','S','v') order by c.relname`,
    defaults: `select d.defaclobjtype,d.defaclacl::text as acl,pg_get_userbyid(d.defaclrole) as owner
      from pg_default_acl d join pg_namespace n on n.oid=d.defaclnamespace
      where n.nspname=$1 order by d.defaclobjtype`,
    sequences: `select sequencename,data_type,start_value,min_value,max_value,
      increment_by,cycle,cache_size from pg_sequences where schemaname=$1 order by sequencename`,
  }
  const result: Record<string, unknown> = {}
  for (const [key, query] of Object.entries(queries)) {
    const rows = await connection.unsafe(query, [schema])
    const normalized = JSON.parse(JSON.stringify(rows).replaceAll(`${schema}.`, 'SCHEMA.'))
    if (key === 'constraints')
      for (const row of normalized) row.definition = canonicalConstraint(row.definition)
    result[key] = normalized
  }
  return result
}
