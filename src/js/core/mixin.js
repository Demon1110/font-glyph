/**
 * 把一组方法挂到已有类的原型上。
 *
 * 每个功能模块都写成 `class XxxMethods { ... }`，方法体里照常写 `this.xxx`，
 * 内部的调用在运行期自然落到同一个实例上，所以拆成多个文件不影响互相调用。
 */
export function mergeMethods(methodsClass, target) {
  for (const key of Object.getOwnPropertyNames(methodsClass.prototype)) {
    if (key === 'constructor') continue;
    Object.defineProperty(target.prototype, key, Object.getOwnPropertyDescriptor(methodsClass.prototype, key));
  }
}