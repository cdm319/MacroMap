import { App, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import { describe, expect, it } from 'vitest';
import { MacroMapStack } from '../src/macromap-stack.js';

const bannedResourceTypes = [
  'AWS::EC2::NatGateway',
  'AWS::EC2::VPCEndpoint',
  'AWS::ECS::Cluster',
  'AWS::ElasticLoadBalancingV2::LoadBalancer',
  'AWS::RDS::DBProxy',
  'AWS::Route53::HostedZone',
] as const;

const app = new App();
const certificateStack = new Stack(app, 'CertificateStack', {
  env: { account: '111111111111', region: 'us-east-1' },
});
const certificate = acm.Certificate.fromCertificateArn(
  certificateStack,
  'Certificate',
  'arn:aws:acm:us-east-1:111111111111:certificate/00000000-0000-0000-0000-000000000001',
);
const stack = new MacroMapStack(app, 'TestStack', {
  certificate,
  env: { account: '111111111111', region: 'eu-west-2' },
  hostedZoneId: 'Z11111111111111111111',
  webAssetPath: new URL('./fixtures/web/', import.meta.url).pathname,
});
const template = Template.fromStack(stack);

describe('approved infrastructure foundation', () => {
  it('uses one auto-pausing Aurora writer with the Data API', () => {
    template.resourceCountIs('AWS::RDS::DBInstance', 1);
    template.hasResourceProperties('AWS::RDS::DBCluster', {
      DatabaseName: 'macromap',
      DeletionProtection: true,
      EnableHttpEndpoint: true,
      Engine: 'aurora-postgresql',
      ManageMasterUserPassword: true,
      ServerlessV2ScalingConfiguration: {
        MaxCapacity: 1,
        MinCapacity: 0,
        SecondsUntilAutoPause: 300,
      },
      StorageEncrypted: true,
    });
    template.hasResourceProperties('AWS::RDS::DBInstance', {
      DBInstanceClass: 'db.serverless',
      PubliclyAccessible: false,
    });
  });

  it('keeps the API private and bounded', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      MemorySize: 256,
      ReservedConcurrentExecutions: 4,
      Timeout: 20,
    });
    template.hasResourceProperties('AWS::ApiGatewayV2::Authorizer', {
      AuthorizerType: 'JWT',
      IdentitySource: ['$request.header.Authorization'],
    });
    template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
      AuthorizationType: 'JWT',
      RouteKey: 'GET /v1/session',
    });
    template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
      AuthorizationType: 'JWT',
      RouteKey: 'PUT /v1/household-settings',
    });
    for (const routeKey of [
      'GET /v1/recipes',
      'PATCH /v1/recipes/meal-types',
      'GET /v1/recipes/{recipeId}',
      'PUT /v1/recipes/{recipeId}',
      'DELETE /v1/recipes/{recipeId}',
      'POST /v1/recipes/{recipeId}/photos',
      'PUT /v1/recipes/{recipeId}/photos/{uploadId}',
      'DELETE /v1/recipes/{recipeId}/photos',
      'GET /v1/weekly-plans',
      'GET /v1/weekly-plans/{weekStart}',
      'GET /v1/weekly-plans/{weekStart}/grocery-list',
      'PATCH /v1/weekly-plans/{weekStart}/grocery-list',
      'PATCH /v1/weekly-plans/{weekStart}',
      'POST /v1/weekly-plans/{weekStart}/approve',
      'POST /v1/weekly-plans/{weekStart}/generate',
      'POST /v1/weekly-plans/{weekStart}/revise',
    ]) {
      template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
        AuthorizationType: 'JWT',
        RouteKey: routeKey,
      });
    }
    template.hasResourceProperties('AWS::ApiGatewayV2::Stage', {
      DefaultRouteSettings: {
        ThrottlingBurstLimit: 10,
        ThrottlingRateLimit: 5,
      },
    });
    template.hasResourceProperties('AWS::Cognito::UserPool', {
      AdminCreateUserConfig: { AllowAdminCreateUserOnly: true },
    });
    template.hasResourceProperties('AWS::Cognito::UserPoolClient', {
      AllowedOAuthFlows: ['code'],
      GenerateSecret: false,
    });
  });

  it('isolates plan generation within its approved compute limit', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      Architectures: ['arm64'],
      MemorySize: 1024,
      ReservedConcurrentExecutions: 1,
      Timeout: 28,
    });
    template.hasResourceProperties('AWS::ApiGatewayV2::Integration', {
      IntegrationUri: {
        'Fn::GetAtt': [Match.stringLikeRegexp('^PlannerFunction'), 'Arn'],
      },
    });
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: {
        Variables: {
          OPENAI_API_KEY_SECRET_NAME: 'macromap/production/openai-api-key',
        },
      },
      MemorySize: 1024,
    });
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: Match.arrayWith([
              'secretsmanager:GetSecretValue',
              'secretsmanager:DescribeSecret',
            ]),
            Resource: Match.anyValue(),
          }),
        ]),
      },
    });
    expect(
      JSON.stringify(template.findResources('AWS::IAM::Policy')),
    ).toContain('secret:macromap/production/openai-api-key');
  });

  it('runs one bounded Friday schedule in the London timezone', () => {
    template.resourceCountIs('AWS::Scheduler::Schedule', 1);
    template.hasResourceProperties('AWS::Scheduler::Schedule', {
      FlexibleTimeWindow: { Mode: 'OFF' },
      ScheduleExpression: 'cron(0 17 ? * FRI *)',
      ScheduleExpressionTimezone: 'Europe/London',
      State: 'ENABLED',
      Target: {
        Arn: {
          'Fn::GetAtt': [Match.stringLikeRegexp('^PlannerFunction'), 'Arn'],
        },
        Input: '{"kind":"weekly-plan-schedule"}',
        RetryPolicy: {
          MaximumEventAgeInSeconds: 3600,
          MaximumRetryAttempts: 2,
        },
      },
    });
    template.hasResourceProperties('AWS::IAM::Role', {
      AssumeRolePolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Principal: { Service: 'scheduler.amazonaws.com' },
          }),
        ]),
      },
      Policies: Match.arrayWith([
        Match.objectLike({
          PolicyDocument: {
            Statement: Match.arrayWith([
              Match.objectLike({
                Action: 'lambda:InvokeFunction',
                Resource: {
                  'Fn::GetAtt': [
                    Match.stringLikeRegexp('^PlannerFunction'),
                    'Arn',
                  ],
                },
              }),
            ]),
          },
        }),
      ]),
    });
  });

  it('stores recipe photos privately and removes abandoned uploads', () => {
    template.hasResourceProperties('AWS::S3::Bucket', {
      BucketEncryption: {
        ServerSideEncryptionConfiguration: [
          {
            ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' },
          },
        ],
      },
      LifecycleConfiguration: {
        Rules: [
          {
            ExpirationInDays: 1,
            Prefix: 'uploads/',
            Status: 'Enabled',
          },
        ],
      },
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
    });
  });

  it('does not introduce expensive or duplicate infrastructure', () => {
    const resources = template.toJSON().Resources as Record<
      string,
      { Type: string }
    >;
    const resourceTypes = Object.values(resources).map(({ Type }) => Type);

    for (const resourceType of bannedResourceTypes) {
      expect(resourceTypes).not.toContain(resourceType);
    }
  });

  it('creates both approved budget thresholds', () => {
    template.resourceCountIs('AWS::Budgets::Budget', 2);
    template.hasResourceProperties('AWS::Budgets::Budget', {
      Budget: { BudgetLimit: { Amount: 8, Unit: 'USD' } },
    });
    template.hasResourceProperties('AWS::Budgets::Budget', {
      Budget: { BudgetLimit: { Amount: 15, Unit: 'USD' } },
    });
  });
});
