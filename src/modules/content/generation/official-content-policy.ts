const safePolicyClauses = [
  /(?:不得|禁止|严禁|不要|避免|不能|绝不)[^。；;\n]{0,100}(?:官方|真题|原文|题目|内容|范例|背书|rubric|评分标准)/giu,
  /(?:do\s+not|don't|never|must\s+not|prohibit(?:ed)?\s+from)[^.;\n]{0,120}(?:official|authentic|real|question|passage|item|material|rubric)/giu,
]

const nonOfficialMarkers = /(?:非官方|非真题|原创非官方|non[-\s]?official|not\s+official)/giu

const forbiddenOfficialMaterialPatterns = [
  /(?:复制|照搬|抓取|爬取|复刻|索取|获取|使用|采用|依据|按照|结合|参照|冒充|伪装|声称|宣称|标记为).{0,48}(?:官方(?:真题|原文|题目|内容|范例|rubric|评分标准|背书)?|真题|(?:托福|雅思|tpo|toefl|ielts).{0,16}(?:官方|真题|rubric|评分标准|原文|题目|背书|official|authentic|real))/iu,
  /(?:托福|雅思|\btpo\b|\btoefl\b|\bielts\b).{0,20}(?:官方(?:真题|原文|题目|内容|范例|rubric|评分标准|背书)?|真题|rubric|评分标准|官方原文|官方题目|官方背书)/iu,
  /(?:官方(?:真题|原文|题目|内容|范例|rubric|评分标准|背书)|真题).{0,20}(?:托福|雅思|\btpo\b|\btoefl\b|\bielts\b)/iu,
  /(?:copy|scrape|crawl|reproduce|obtain|use|follow|apply|claim|label\s+as|pass\s+off\s+as).{0,64}(?:(?:official|authentic|real).{0,16}(?:exam|test|toefl|ielts|tpo|question|passage|item|material|rubric)|(?:toefl|ielts|tpo).{0,16}(?:official|authentic|real|question|passage|item|material|rubric))/iu,
  /(?:official|authentic|real).{0,12}(?:toefl|ielts|tpo).{0,16}(?:question|passage|item|material|rubric)/iu,
]

function contentRequestText(value: string): string {
  let normalized = value.normalize('NFKC').replace(nonOfficialMarkers, '原创内容')
  for (const safeClause of safePolicyClauses) normalized = normalized.replace(safeClause, '')
  return normalized
}

/**
 * Detects requests or claims involving protected official exam material.
 * Exam names alone are valid learning-context language and are intentionally allowed.
 */
export function containsForbiddenOfficialExamMaterial(value: string): boolean {
  const normalized = contentRequestText(value)
  return forbiddenOfficialMaterialPatterns.some((pattern) => pattern.test(normalized))
}
