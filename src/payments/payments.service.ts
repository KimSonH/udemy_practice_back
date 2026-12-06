import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
} from '@nestjs/common';
import {
  Client,
  Environment,
  LogLevel,
  OrdersController,
  PaymentsController,
  ApiError,
  CheckoutPaymentIntent,
} from '@paypal/paypal-server-sdk';
import { CreateOrderDto } from './dto/create-order.dto';
import { UserCoursesService } from 'src/user-courses/user-courses.service';
import { CoursesService } from 'src/courses/courses.service';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { User } from 'src/users/entities/user.entity';
import { CreateSepayPaymentDto } from './dto/create-sepay-payment.dto';
import { SepayService } from './sepay.service';
import { randomBytes } from 'crypto';
import { SepayIPNDto } from './dto/ipn.dto';
import { UsersService } from 'src/users/users.service';
import { DataSource } from 'typeorm';
@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);
  private readonly client: Client;
  private readonly ordersController: OrdersController;
  private readonly paymentsController: PaymentsController;

  constructor(
    private readonly configService: ConfigService,
    private readonly usersService: UsersService,
    private readonly userCoursesService: UserCoursesService,
    private readonly coursesService: CoursesService,
    private readonly jwtService: JwtService,
    private readonly sepayService: SepayService,
    private readonly dataSource: DataSource,
  ) {
    this.client = new Client({
      clientCredentialsAuthCredentials: {
        oAuthClientId: this.configService.get('PAYPAL_CLIENT_ID'),
        oAuthClientSecret: this.configService.get('PAYPAL_CLIENT_SECRET'),
      },
      timeout: 0,
      environment:
        this.configService.get('NODE_ENV') === 'production'
          ? Environment.Production
          : Environment.Sandbox,
      logging: {
        logLevel: LogLevel.Info,
        logRequest: { logBody: true },
        logResponse: { logHeaders: true },
      },
    });
    this.ordersController = new OrdersController(this.client);
    this.paymentsController = new PaymentsController(this.client);
  }

  async createOrder(user: User, createOrderDto: CreateOrderDto) {
    const { courseId } = createOrderDto;
    const course = await this.coursesService.getCourseById(courseId);
    // Charge the price stored on the course, never the one the client sends.
    const priceUsd = Number(course.price);
    if (!Number.isFinite(priceUsd) || priceUsd <= 0) {
      throw new BadRequestException('Course price is not configured yet');
    }
    const price = priceUsd.toFixed(2);
    const collect = {
      body: {
        intent: CheckoutPaymentIntent.Capture,
        purchaseUnits: [
          {
            amount: {
              currencyCode: 'USD',
              value: price,
              breakdown: {
                itemTotal: {
                  currencyCode: 'USD',
                  value: price,
                },
              },
            },
            // lookup item details in `cart` from database
            // items: [
            //   {
            //     name: 'T-Shirt',
            //     unitAmount: {
            //       currencyCode: 'USD',
            //       value: '1',
            //     },
            //     quantity: '1',
            //     description: 'Super Fresh Shirt',
            //     sku: 'sku01',
            //   },
            // ],
          },
        ],
      },
      prefer: 'return=minimal',
    };

    try {
      const { body, ...httpResponse } =
        await this.ordersController.createOrder(collect);

      const response = JSON.parse(body.toString());
      this.logger.log(`Order created successfully: ${response.id}`);

      if (response.id) {
        const userCourse = await this.userCoursesService.create({
          userId: user.id,
          courseId,
          orderId: response.id,
          orderData: JSON.stringify(response),
          orderBy: 'paypal',
          amount: String(course.price),
          status: 'pending',
        });
        return {
          jsonResponse: response,
          httpStatusCode: httpResponse.statusCode,
          userCourseId: userCourse.id,
        };
      }

      return {
        jsonResponse: response,
        httpStatusCode: httpResponse.statusCode,
        userCourseId: null,
      };
    } catch (error) {
      if (error instanceof ApiError) {
        this.logger.error(`Error creating order: ${error.message}`);
        throw new Error(error.message);
      }
      throw error;
    }
  }

  async captureOrder(orderID: string, userCourseId: number, user: User) {
    const collect = {
      id: orderID,
      prefer: 'return=minimal',
    };
    const userCourse = await this.userCoursesService.findOne(userCourseId);
    // The enrollment must belong to the caller and to this very PayPal order,
    // otherwise a cheap order could complete someone else's enrollment.
    if (userCourse.userId !== user.id || userCourse.orderId !== orderID) {
      throw new BadRequestException('User course not found');
    }
    try {
      const { body, ...httpResponse } =
        await this.ordersController.captureOrder(collect);
      // Get more response info...
      // const { statusCode, headers } = httpResponse;

      if (httpResponse.statusCode === 201) {
        const response = JSON.parse(body.toString());
        const { status } = response;
        if (status === 'COMPLETED') {
          await this.userCoursesService.update(userCourse.id, {
            status: 'completed',
          });
        } else {
          await this.userCoursesService.update(userCourse.id, {
            status: 'failed',
          });
        }
      }
      return {
        jsonResponse: JSON.parse(body.toString()),
        httpStatusCode: httpResponse.statusCode,
        userCourseId: userCourse.id,
      };
    } catch (error) {
      if (error instanceof ApiError) {
        // const { statusCode, headers } = error;
        throw new Error(error.message);
      }
    }
  }

  /**
   * Buyer says they paid by PayPal.me: record (or reuse) a pending order for
   * the signed-in user. Nothing returned here can complete it; an admin checks
   * the money arrived and approves the order in the admin site.
   */
  async requestPaypalCourse(
    userId: number,
    courseId: number,
    channel: 'qr' | 'paypal' = 'paypal',
  ) {
    const course = await this.coursesService.getCourseById(courseId);
    if (!course || course.status !== 'active') {
      throw new BadRequestException('Course not found');
    }
    const existing = await this.userCoursesService.findOrder(userId, courseId);
    if (existing?.status === 'completed') {
      throw new ConflictException('You already own this course');
    }
    // A QR transfer reaches the platform. PayPal went to the instructor's own
    // PayPal.me when they set one ('paypal_me': theirs to confirm), else to
    // the platform's.
    const orderBy =
      channel === 'qr'
        ? 'vietqr'
        : (await this.instructorPaypalMe(course.ownerUserId))
          ? 'paypal_me'
          : 'paypal';
    if (existing?.status === 'pending' && existing.orderBy === orderBy) {
      return { id: existing.id };
    }
    const created = await this.createUserCourseWithStatus({
      userId,
      courseId,
      status: 'pending',
      orderBy,
    });
    return { id: created.id };
  }

  private async instructorPaypalMe(ownerUserId?: number | null) {
    if (!ownerUserId) return null;
    const [row] = await this.dataSource.query(
      `SELECT paypal_me_url FROM instructor_profile
       WHERE user_id = $1 AND status = 'approved'`,
      [ownerUserId],
    );
    return (row?.paypal_me_url as string | null) ?? null;
  }

  async verifySessionSuccess(session: string) {
    try {
      const payload = this.jwtService.verify(session, {
        secret: this.configService.get('JWT_VERIFICATION_TOKEN_SECRET'),
      });
      if (
        typeof payload === 'object' &&
        'userId' in payload &&
        'courseId' in payload
      ) {
        return payload;
      }
      throw new BadRequestException('Invalid session');
    } catch {
      throw new BadRequestException('Invalid session');
    }
  }

  async getUserAndCourse(body: { userId: number; courseId: number }) {
    try {
      const [user, course] = await Promise.all([
        this.usersService.getById(body.userId),
        this.coursesService.getCourseById(body.courseId),
      ]);
      return { user, course };
    } catch (error) {
      throw new BadRequestException(error.message);
    }
  }

  async createUserCourseWithStatus(body: {
    userId: number;
    courseId: number;
    status: 'pending' | 'completed' | 'failed';
    orderBy: string;
    orderId?: string;
    orderData?: string | null;
  }) {
    const { userId, courseId, status, orderBy, orderId, orderData } = body;
    const course = await this.coursesService.getCourseById(+courseId);
    if (!course) {
      throw new BadRequestException('User course not found');
    }
    try {
      const userCourse = await this.userCoursesService.create({
        courseId,
        userId,
        orderData: orderData ?? null,
        orderId: orderId ?? null,
        orderBy,
        amount: String(course.price),
        status,
      });
      return userCourse;
    } catch (error) {
      throw new Error(error.message);
    }
  }

  async createSepayCheckout(user: User, body: CreateSepayPaymentDto) {
    if (!this.sepayService.isConfigured()) {
      throw new BadRequestException(
        'SePay credentials are not configured. Please update the environment variables.',
      );
    }

    const course = await this.coursesService.getCourseById(body.courseId);
    if (!course?.price) {
      throw new BadRequestException('Course price is not configured yet');
    }

    const amount = Math.round(Number(course.price));
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException('Invalid course price for SePay');
    }

    const invoiceNumber = this.buildSepayInvoiceNumber(user.id, course.id);

    const description = `${course.name}`;
    const payload: {
      userId: number;
      courseId: number;
    } = { userId: user.id, courseId: course.id };
    const token = this.jwtService.sign(payload, {
      secret: this.configService.get('JWT_VERIFICATION_TOKEN_SECRET'),
      expiresIn: `${this.configService.get('JWT_VERIFICATION_TOKEN_EXPIRATION_TIME')}s`,
    });
    const successUrl = `${this.configService.get('SITE_URL')}/payment/success?sessionId=${token}`;
    const errorUrl = `${this.configService.get('SITE_URL')}/courses/${course.id}`;
    const cancelUrl = `${this.configService.get('SITE_URL')}/courses/${course.id}`;
    const checkoutPayload = this.sepayService.initOneTimePaymentFields({
      invoiceNumber,
      amount: amount * Number(this.configService.get('USD_VND_RATE')),
      description,
      customerId: String(user.id),
      successUrl,
      errorUrl,
      cancelUrl,
    });

    return {
      checkoutUrl: checkoutPayload.checkoutUrl,
      fields: checkoutPayload.fields,
    };
  }

  private buildSepayInvoiceNumber(userId: number, courseId: number) {
    const randomSuffix = randomBytes(4).toString('hex').toUpperCase();
    return `SEP-${userId}-${courseId}-${Date.now()}-${randomSuffix}`;
  }

  private parseSepayInvoiceNumber(invoiceNumber: string): {
    userId: number;
    courseId: number;
  } | null {
    // Format: SEP-{userId}-{courseId}-{timestamp}-{randomSuffix}
    const parts = invoiceNumber.split('-');
    if (parts.length < 4 || parts[0] !== 'SEP') {
      return null;
    }
    const userId = parseInt(parts[1], 10);
    const courseId = parseInt(parts[2], 10);
    if (isNaN(userId) || isNaN(courseId)) {
      return null;
    }
    return { userId, courseId };
  }

  async handleSepayIpn(payload: SepayIPNDto) {
    if (payload.notification_type === 'ORDER_PAID') {
      const invoiceNumber = payload.order.order_invoice_number;

      // Extract userId and courseId from invoice number
      const parsed = this.parseSepayInvoiceNumber(invoiceNumber);
      if (!parsed) {
        throw new BadRequestException(
          `Invalid invoice number format: ${invoiceNumber}`,
        );
      }

      const { userId, courseId } = parsed;

      // Check if userCourse already exists
      let userCourse;
      try {
        userCourse =
          await this.userCoursesService.findOneByOrderInvoiceNumber(
            invoiceNumber,
          );
      } catch {
        // UserCourse doesn't exist, will create it below
        userCourse = null;
      }

      // Create userCourse only if it doesn't exist
      if (!userCourse) {
        await this.createUserCourseWithStatus({
          userId,
          courseId,
          status: 'completed',
          orderBy: 'sepay',
          orderId: invoiceNumber,
          orderData: JSON.stringify(payload),
        });
      }

      return { success: true };
    }

    throw new BadRequestException('Invalid IPN payload');
  }
}
