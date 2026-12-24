import { BaseDemoController } from './base-demo.controller';
import { BaseDemoService } from './base-demo.service';

describe('BaseDemoController', () => {
  it('getHello returns Hello World!', () => {
    const controller = new BaseDemoController(new BaseDemoService(), {} as any);
    expect(controller.getHello()).toBe('Hello World!');
  });
});
