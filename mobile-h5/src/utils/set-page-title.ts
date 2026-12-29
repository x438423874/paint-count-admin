export default function setPageTitle(name?: string | symbol): void {
  const nameMap: Record<string, string> = {
    'Home': '漆账本',
    'WorkOrder': '工单列表',
    'WorkOrderDetail': '工单详情',
    'WorkOrderCreate': '创建工单',
    'Statistics': '数据统计',
    'Profile': '我的',
    'Login': '登录',
    '/manage/reconcile': '月度对账与封单',
    '/manage/basic': '部位与模板管理',
    '/manage/shops': '门店基础设置',
    '/manage/users': '员工账号权限',
    '/manage/price-rule': '门店元价设置',
  }
  const title = nameMap[name as string] || '漆账本'
  window.document.title = name && title !== '漆账本' ? `${title} - 漆账本` : '漆账本'
}
