"use strict";

const path = require("path");

/** @type {import("webpack").Configuration} */
const config = {
  ignoreWarnings: [
    /Critical dependency: the request of a dependency is an expression/
  ],
  target: "node",
  entry: "./src/extension.ts",
  output: {
    filename: "extension.js",
    path: path.resolve(__dirname, "../out"),
    libraryTarget: "commonjs2",
    devtoolModuleFilenameTemplate: "file:///[absolute-resource-path]",
    clean: true
  },
  resolve: {
    extensions: [".ts", ".js"]
  },
  module: {
    rules: [
      {
        test: /\.ts$/,
        exclude: /node_modules/,
        loader: "ts-loader",
        options: {
          transpileOnly: true
        }
      }
    ]
  },
  externals: {
    vscode: "commonjs vscode",
    // chokidar's optional macOS native watcher; it falls back when missing
    fsevents: "commonjs fsevents",
    "original-fs": "commonjs original-fs"
  }
};

module.exports = config;
