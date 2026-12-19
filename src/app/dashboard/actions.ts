'use server'

import {
  type LoginActionState,
  loginAdmin as loginAdminService,
  logoutAdmin as logoutAdminService,
} from '@/modules/auth/service'

export async function loginAdmin(
  previousState: LoginActionState,
  formData: FormData,
): Promise<LoginActionState> {
  return loginAdminService(previousState, formData)
}

export async function logoutAdmin(): Promise<never> {
  return logoutAdminService()
}
