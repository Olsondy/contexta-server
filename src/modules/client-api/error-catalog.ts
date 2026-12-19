export type ClientApiErrorDefinition = {
  code: string
  status: 400 | 401 | 403 | 404 | 409 | 410 | 422 | 429 | 500 | 503
  message: string
}

export const clientApiErrors = {
  invalidRequest: { code: 'INVALID_REQUEST', status: 422, message: '请求内容无效' },
  authenticationRequired: {
    code: 'AUTHENTICATION_REQUIRED',
    status: 401,
    message: '请先登录',
  },
  authenticationFailed: {
    code: 'AUTHENTICATION_FAILED',
    status: 401,
    message: '身份认证失败',
  },
  sessionExpired: { code: 'SESSION_EXPIRED', status: 401, message: '登录状态已过期' },
  accountSuspended: { code: 'ACCOUNT_SUSPENDED', status: 403, message: '账户已停用' },
  accountClosurePending: {
    code: 'ACCOUNT_CLOSURE_PENDING',
    status: 403,
    message: '账户正在等待关闭',
  },
  closureActionInvalid: {
    code: 'CLOSURE_ACTION_INVALID',
    status: 401,
    message: '关闭操作凭证无效或已过期',
  },
  closureReauthenticationRequired: {
    code: 'CLOSURE_REAUTHENTICATION_REQUIRED',
    status: 401,
    message: '需要重新完成身份认证',
  },
  closureRequestNotFound: {
    code: 'CLOSURE_REQUEST_NOT_FOUND',
    status: 404,
    message: '关闭申请不存在',
  },
  closureStateConflict: {
    code: 'CLOSURE_STATE_CONFLICT',
    status: 409,
    message: '账户关闭状态已变化',
  },
  oauthProviderDenied: {
    code: 'OAUTH_PROVIDER_DENIED',
    status: 400,
    message: '第三方授权未完成',
  },
  oauthStateInvalid: {
    code: 'OAUTH_STATE_INVALID',
    status: 400,
    message: 'OAuth state 无效',
  },
  oauthTransactionExpired: {
    code: 'OAUTH_TRANSACTION_EXPIRED',
    status: 410,
    message: 'OAuth 请求已过期',
  },
  oauthCallbackReplayed: {
    code: 'OAUTH_CALLBACK_REPLAYED',
    status: 409,
    message: 'OAuth 回调已处理',
  },
  handoffInvalid: {
    code: 'HANDOFF_INVALID',
    status: 401,
    message: '登录交接凭证无效',
  },
  handoffExpired: {
    code: 'HANDOFF_EXPIRED',
    status: 410,
    message: '登录交接凭证已过期',
  },
  handoffReplayed: {
    code: 'HANDOFF_REPLAYED',
    status: 409,
    message: '登录交接凭证已使用',
  },
  refreshTokenReused: {
    code: 'REFRESH_TOKEN_REUSED',
    status: 401,
    message: '刷新凭证已被重复使用',
  },
  reauthenticationRequired: {
    code: 'REAUTHENTICATION_REQUIRED',
    status: 401,
    message: '需要重新完成身份认证',
  },
  phoneAlreadyBound: {
    code: 'PHONE_ALREADY_BOUND',
    status: 409,
    message: '该手机号当前无法绑定',
  },
  idempotencyKeyRequired: {
    code: 'IDEMPOTENCY_KEY_REQUIRED',
    status: 400,
    message: '缺少 Idempotency-Key',
  },
  idempotencyConflict: {
    code: 'IDEMPOTENCY_CONFLICT',
    status: 409,
    message: '幂等键已用于其他请求',
  },
  wordbookNotFound: { code: 'WORDBOOK_NOT_FOUND', status: 404, message: '词本不存在' },
  buddyAssetBundleNotFound: {
    code: 'BUDDY_ASSET_BUNDLE_NOT_FOUND',
    status: 404,
    message: '伙伴素材包不存在',
  },
  wordbookUnavailable: {
    code: 'WORDBOOK_UNAVAILABLE',
    status: 409,
    message: '词本当前不可用',
  },
  releaseItemNotFound: {
    code: 'RELEASE_ITEM_NOT_FOUND',
    status: 404,
    message: '发布词条不存在',
  },
  releaseChanged: {
    code: 'RELEASE_CHANGED',
    status: 409,
    message: '当前发布已变化，请刷新后重试',
  },
  releaseRevoked: {
    code: 'RELEASE_REVOKED',
    status: 410,
    message: '当前发布已吊销',
  },
  contentUnavailable: {
    code: 'CONTENT_UNAVAILABLE',
    status: 404,
    message: '当前词条没有可用内容',
  },
  contentUpdated: {
    code: 'CONTENT_UPDATED',
    status: 409,
    message: '题目内容已更新，请重新开始练习',
  },
  noTrainingQuestions: {
    code: 'NO_TRAINING_QUESTIONS',
    status: 409,
    message: '当前词条没有可训练题目',
  },
  noReviewQuestions: {
    code: 'NO_REVIEW_QUESTIONS',
    status: 409,
    message: '当前词条没有待复习题目',
  },
  sessionNotFound: {
    code: 'SESSION_NOT_FOUND',
    status: 404,
    message: '训练会话不存在',
  },
  practiceClockConflict: {
    code: 'PRACTICE_CLOCK_CONFLICT',
    status: 409,
    message: '练习计时已更新，请重新开始计时',
  },
  practiceIntervalsRetired: {
    code: 'PRACTICE_INTERVALS_RETIRED',
    status: 410,
    message: '练习计时方式已更新，请升级客户端',
  },
  sessionTerminal: {
    code: 'SESSION_TERMINAL',
    status: 409,
    message: '训练会话已经结束',
  },
  questionNotFound: {
    code: 'QUESTION_NOT_FOUND',
    status: 404,
    message: '题目不属于当前会话',
  },
  questionAlreadyAnswered: {
    code: 'QUESTION_ALREADY_ANSWERED',
    status: 409,
    message: '题目已经处理',
  },
  sessionVersionConflict: {
    code: 'SESSION_VERSION_CONFLICT',
    status: 409,
    message: '训练进度已在其他设备更新',
  },
  clientEventIdConflict: {
    code: 'CLIENT_EVENT_ID_CONFLICT',
    status: 409,
    message: '客户端事件标识已使用',
  },
  wordNotAvailableInContext: {
    code: 'WORD_NOT_AVAILABLE_IN_CONTEXT',
    status: 409,
    message: '单词在该词本中不可用',
  },
  insufficientPoints: { code: 'INSUFFICIENT_POINTS', status: 409, message: '积分不足' },
  buddyNotAvailable: {
    code: 'BUDDY_NOT_AVAILABLE',
    status: 404,
    message: '伙伴当前不可获得',
  },
  buddyAlreadyOwned: {
    code: 'BUDDY_ALREADY_OWNED',
    status: 409,
    message: '已经拥有该伙伴',
  },
  buddyNotOwned: {
    code: 'BUDDY_NOT_OWNED',
    status: 409,
    message: '尚未拥有该伙伴',
  },
  buddyFormNotAvailable: {
    code: 'BUDDY_FORM_NOT_AVAILABLE',
    status: 404,
    message: '伙伴形态不可用',
  },
  buddyFormLocked: { code: 'BUDDY_FORM_LOCKED', status: 409, message: '伙伴形态尚未解锁' },
  mediaNotAvailable: {
    code: 'MEDIA_NOT_AVAILABLE',
    status: 404,
    message: '音频不可用',
  },
  mediaTemporarilyUnavailable: {
    code: 'MEDIA_TEMPORARILY_UNAVAILABLE',
    status: 503,
    message: '音频服务暂时不可用',
  },
  rateLimited: { code: 'RATE_LIMITED', status: 429, message: '请求过于频繁' },
  wordbookAccessRequired: {
    code: 'WORDBOOK_ACCESS_REQUIRED',
    status: 403,
    message: '需要词本权益才能学习这个词',
  },
  redemptionCodeInvalid: {
    code: 'REDEMPTION_CODE_INVALID',
    status: 404,
    message: '兑换码无效',
  },
  redemptionCodeExpired: {
    code: 'REDEMPTION_CODE_EXPIRED',
    status: 410,
    message: '兑换码已过期',
  },
  entitlementAlreadyOwned: {
    code: 'ENTITLEMENT_ALREADY_OWNED',
    status: 409,
    message: '已经拥有该词本权益',
  },
  productUnavailable: { code: 'PRODUCT_UNAVAILABLE', status: 409, message: '商品暂不可购买' },
  membershipActive: { code: 'MEMBERSHIP_ACTIVE', status: 409, message: '会员有效期内无需购买单本' },
  pendingOrder: { code: 'PENDING_ORDER', status: 409, message: '支付正在确认，请稍后查看' },
  paymentSigningFailed: {
    code: 'PAYMENT_SIGNING_FAILED',
    status: 503,
    message: '支付签名失败，请重新登录后重试',
  },
  purchaseOrderNotFound: { code: 'ORDER_NOT_FOUND', status: 404, message: '购买订单不存在' },
  storeAccountUnavailable: {
    code: 'STORE_ACCOUNT_UNAVAILABLE',
    status: 403,
    message: '账户当前不可购买',
  },
  reportLimitReached: {
    code: 'REPORT_LIMIT_REACHED',
    status: 429,
    message: '今天反馈次数已达上限，明天再试',
  },
  ownShareChallenge: {
    code: 'OWN_SHARE_CHALLENGE',
    status: 409,
    message: '自己分享的题请在练习中作答',
  },
  shareChallengeNotFound: {
    code: 'SHARE_CHALLENGE_NOT_FOUND',
    status: 404,
    message: '挑战不存在',
  },
  shareChallengeUnavailable: {
    code: 'SHARE_CHALLENGE_UNAVAILABLE',
    status: 409,
    message: '这道题已更新，去词本看看吧',
  },
  avatarUploadNotAvailable: {
    code: 'AVATAR_UPLOAD_NOT_AVAILABLE',
    status: 403,
    message: '当前不支持上传头像',
  },
  avatarImageInvalid: {
    code: 'AVATAR_IMAGE_INVALID',
    status: 422,
    message: '图片无法处理',
  },
  avatarStorageUnavailable: {
    code: 'AVATAR_STORAGE_UNAVAILABLE',
    status: 503,
    message: '头像服务暂时不可用',
  },
  avatarNotFound: { code: 'AVATAR_NOT_FOUND', status: 404, message: '头像不存在' },
  userAgreementVersionOutdated: {
    code: 'USER_AGREEMENT_VERSION_OUTDATED',
    status: 409,
    message: '用户服务协议已更新，请阅读后重新确认',
  },
  providerUnavailable: {
    code: 'PROVIDER_UNAVAILABLE',
    status: 503,
    message: '身份认证服务暂时不可用',
  },
  internalError: { code: 'INTERNAL_ERROR', status: 500, message: '服务暂时不可用' },
} as const satisfies Record<string, ClientApiErrorDefinition>

export type ClientApiError = (typeof clientApiErrors)[keyof typeof clientApiErrors]
