declare module "*.wasm?url&inline" {
  const url: string;
  export default url;
}
declare module "*.wasm" {
  const binary: WebAssembly.Module;
  export default binary;
}
