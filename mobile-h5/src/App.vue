<script setup lang="ts">
import { useRouteCacheStore } from '@/stores'

useHead({
  title: '漆账本',
  meta: [
    {
      name: 'description',
      content: '漆账本 PAINTLEDGER - 移动端工作台',
    },
    {
      name: 'theme-color',
      content: '#FFFFFF',
    },
  ],
})

const routeCacheStore = useRouteCacheStore()

const keepAliveRouteNames = computed(() => {
  return routeCacheStore.routeCaches
})
</script>

<template>
  <!-- H5 本期只做浅色：固定 light，不跟随系统深色（F12） -->
  <van-config-provider theme="light">
    <nav-bar />
    <router-view v-slot="{ Component }">
      <section class="app-wrapper">
        <keep-alive :include="keepAliveRouteNames">
          <component :is="Component" />
        </keep-alive>
      </section>
    </router-view>
    <tab-bar />
  </van-config-provider>
</template>

<style scoped>
.app-wrapper {
  width: 100%;
  position: relative;
}
</style>
