import { AppController } from './app.controller';
import { AppService } from './app.service';

describe('AppController', () => {
  it('getHello returns Hello World!', () => {
    const service = new AppService();
    // 仅调用 getHello，其余健康检查依赖不参与本次断言，传空对象占位
    const AppCtor: any = AppController;
    const appController = new AppCtor(
      service,
      ...Array.from({ length: 20 }, () => ({})),
    );
    expect(appController.getHello()).toBe('Hello World!');
  });
});
