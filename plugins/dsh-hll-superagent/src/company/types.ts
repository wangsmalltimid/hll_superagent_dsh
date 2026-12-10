/** Public status never includes authentication material. */
export type CompanyState = 'ready' | 'login_required' | 'missing' | 'error' | 'checking'
export interface CompanyServiceStatus {
  id: string
  label: string
  state: CompanyState
  detail: string
  login?: boolean
}
export interface CompanyStatus {
  revision: number
  phase: 'idle' | 'checking' | 'refreshing' | 'login_required' | 'ready' | 'error'
  services: CompanyServiceStatus[]
  loginRequired: boolean
  updatedAt: string
}
