declare module "nodemailer" {
  namespace nodemailer {
    export type Transporter = any;
  }
  const nodemailer: any;
  export default nodemailer;
}

declare module "node-cron" {
  namespace cron {
    export type ScheduledTask = any;
  }
  const cron: any;
  export default cron;
}
