<script setup lang="ts">
import PwdLogin from './modules/pwd-login.vue';

interface Props {
  /** The login module */
  module?: UnionKey.LoginModule;
}

defineProps<Props>();
</script>

<template>
  <div class="login-page">
    <section class="login-brand">
      <div class="login-brand__top">
        <SystemLogo class="login-brand__logo" />
        <div>
          <div class="login-brand__name">漆账本</div>
          <div class="login-brand__en">PAINTLEDGER</div>
        </div>
      </div>
      <div class="login-brand__body">
        <h1 class="login-brand__slogan">把每一幅漆，<br />算清楚。</h1>
        <p class="login-brand__desc">工单是流水，幅数是账，封单是月结。</p>
      </div>
      <div class="login-brand__foot">车间用 H5 快速录单 · 办公室用工位台批量核对</div>
    </section>

    <section class="login-main">
      <div class="login-mobile-brand">
        <SystemLogo class="text-28px text-primary" />
        <span>漆账本</span>
      </div>
      <div class="login-card">
        <div class="login-card__head">
          <h2 class="login-card__title">登录漆账本</h2>
          <p class="login-card__sub">使用门店账号进入清漆工位台</p>
        </div>
        <PwdLogin />
        <div class="login-card__foot">忘记密码请联系门店管理员重置</div>
      </div>
      <div class="login-copy">漆账本 PAINTLEDGER · 喷漆幅数统计系统</div>
    </section>
  </div>
</template>

<style scoped>
.login-page {
  display: flex;
  min-height: 100vh;
  background: var(--w-bg);
}

.login-brand {
  display: flex;
  flex-shrink: 0;
  flex-direction: column;
  justify-content: space-between;
  width: 560px;
  padding: 48px 48px 36px;
  background: var(--w-blue-d);
  color: var(--w-on-blue);
}

.login-brand__top {
  display: flex;
  align-items: center;
  gap: 12px;
}

.login-brand__logo {
  font-size: 44px;
  color: var(--w-on-blue);
}

.login-brand__name {
  font-size: 22px;
  font-weight: 800;
  line-height: 1.2;
  letter-spacing: 0.02em;
}

.login-brand__en {
  margin-top: 2px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.22em;
  opacity: 0.72;
}

.login-brand__body {
  padding: 24px 0;
}

.login-brand__slogan {
  margin: 0;
  font-size: 44px;
  font-weight: 800;
  line-height: 1.24;
  letter-spacing: 0.01em;
}

.login-brand__desc {
  margin: 18px 0 0;
  font-size: 15px;
  line-height: 1.6;
  opacity: 0.82;
}

.login-brand__foot {
  font-size: 12px;
  letter-spacing: 0.02em;
  opacity: 0.66;
}

.login-main {
  position: relative;
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 40px 24px;
}

.login-mobile-brand {
  display: none;
  align-items: center;
  gap: 8px;
  margin-bottom: 20px;
  color: var(--w-ink);
  font-size: 20px;
  font-weight: 800;
}

.login-card {
  width: 392px;
  max-width: 100%;
  padding: 28px 28px 20px;
  border: 1px solid var(--w-line);
  border-radius: 16px;
  background: var(--w-surf);
  box-shadow: 0 8px 24px rgba(11, 21, 38, 0.06);
}

.login-card__head {
  margin-bottom: 20px;
}

.login-card__title {
  margin: 0;
  color: var(--w-ink);
  font-size: 20px;
  font-weight: 800;
  line-height: 1.3;
}

.login-card__sub {
  margin: 6px 0 0;
  color: var(--w-ink3);
  font-size: 12.5px;
}

.login-card__foot {
  margin-top: 18px;
  padding-top: 14px;
  border-top: 1px solid var(--w-line);
  color: var(--w-ink4);
  font-size: 12px;
  text-align: center;
}

.login-copy {
  margin-top: 20px;
  color: var(--w-ink4);
  font-size: 11.5px;
  letter-spacing: 0.02em;
}

@media (max-width: 960px) {
  .login-brand {
    display: none;
  }

  .login-mobile-brand {
    display: flex;
  }
}
</style>
